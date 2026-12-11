import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { compareVersions, releaseBytes } from '../terminal/update.js';

const exec = promisify(execFile);
test('稳定更新按数字比较版本', () => {
  assert(compareVersions('1.10.0','1.9.99') > 0);
  assert(compareVersions('1.0.0','2.0.0') < 0);
  assert.throws(() => compareVersions('release','1.0.0'));
});

test('同一个全局安装命令能升级、拒绝坏包和伪签名、重复运行和保留较新版本', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'textdesk-upgrade-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const src = join(root,'src'), prefix = join(root,'prefix');
  await mkdir(join(src,'terminal'), {recursive:true});
  const keys = generateKeyPairSync('ed25519');
  let manifest, bytes, interrupted = false, downloads = 0;
  const server = createServer((req,res) => {
    if (req.url === '/latest.json') return res.end(JSON.stringify(manifest));
    downloads++;
    if (interrupted) {
      res.writeHead(200, {'Content-Length':bytes.length});
      res.write(bytes.subarray(0,10));
      return setImmediate(() => res.destroy());
    }
    res.end(bytes);
  });
  await new Promise((ok,fail) => server.once('error',fail).listen(0,'127.0.0.1',ok));
  t.after(() => new Promise((ok) => server.close(ok)));
  const name = 'text-collab-terminal', url = 'http://127.0.0.1:' + server.address().port + '/latest.json';
  const opts = {cwd:src, env:{...process.env, npm_config_cache:join(root,'cache')}};
  const npmCli = process.env.npm_execpath || (process.platform === 'win32' ? join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js') : '');
  const npm = (...args) => exec(npmCli ? process.execPath : 'npm', npmCli ? [npmCli,...args] : args, opts);
  const pkg = {name, type:'module', bin:{textdesk:'cli.js'}, textdeskUpdate:{url,publicKey:keys.publicKey.export({type:'spki',format:'pem'})}};
  await cp(new URL('../terminal/update.js', import.meta.url),join(src,'terminal','update.js'));
  await cp(new URL('../terminal/file-lock.js', import.meta.url),join(src,'terminal','file-lock.js'));
  await writeFile(join(src,'cli.js'),"#!/usr/bin/env node\nimport {updateTerminal} from './terminal/update.js'; console.log(await updateTerminal());\n");
  async function pack(version) {
    await writeFile(join(src,'package.json'), JSON.stringify({...pkg, version}));
    await npm('pack','--offline','--ignore-scripts','--pack-destination',root);
    return join(root,name+'-'+version+'.tgz');
  }
  function publish(version, archive) {
    manifest = {name, version, size:archive.length, sha256:createHash('sha256').update(archive).digest('hex')};
    manifest.signature = sign(null, releaseBytes(manifest), keys.privateKey).toString('base64');
  }
  const old = await pack('1.0.0'), next = await readFile(await pack('1.1.0'));
  await npm('install','-g','--prefix',prefix,'--offline','--ignore-scripts','--no-audit','--no-fund',old);
  const installed = join(prefix, ...(process.platform === 'win32' ? [] : ['lib']), 'node_modules',name);
  const run = () => exec(process.execPath,[join(installed,'cli.js')],opts);
  const version = async () => JSON.parse(await readFile(join(installed,'package.json'))).version;
  publish('1.1.0',next);
  bytes = Buffer.alloc(next.length);
  await assert.rejects(run(), /安装包校验失败/);
  assert.equal(await version(),'1.0.0');
  bytes = next;
  interrupted = true;
  await assert.rejects(run(), /无法完整读取更新地址/);
  assert.equal(await version(),'1.0.0');
  interrupted = false;
  manifest.version = '1.2.0';
  const before = downloads;
  await assert.rejects(run(), /签名或内容校验失败/);
  assert.equal(downloads,before);
  publish('1.1.0',next);
  const updated = await Promise.all([run(),run()]);
  assert(updated.some((r) => r.stdout.includes('升级到 1.1.0')));
  assert.equal(await version(),'1.1.0');
  const count = downloads;
  assert.match((await run()).stdout,/已是最新版/);
  publish('1.0.0',await readFile(old));
  assert.match((await run()).stdout,/高于更新频道/);
  assert.equal(downloads,count);
  assert.equal(await version(),'1.1.0');
});

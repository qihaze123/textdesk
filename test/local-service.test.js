import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { localOrigin, openAutomatic, openService, stopService } from '../terminal/local-service.js';

test('默认地址固定 3270，自动开房遇到旧服务时提示升级并在原地址重启', async (t) => {
  assert.equal(new URL(localOrigin()).port, '3270');
  const root = await mkdtemp(join(tmpdir(), 'textdesk-fixed-'));
  const old = createServer((req, res) => {
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify(req.url === '/health' ? {ok:true} : {archive:'/terminal/text-collab-terminal-1.5.0.tgz'}));
  });
  old.listen(0, '127.0.0.1');
  await once(old, 'listening');
  const port = old.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const alias = 'http://localhost:' + port;
  t.after(async () => {
    if (old.listening) await new Promise((resolve) => old.close(resolve));
    await stopService(origin, root);
    await rm(root, {recursive:true, force:true});
  });
  assert.equal(await openService(origin, root), origin);
  await assert.rejects(openAutomatic(origin, root), /版本与终端不同/);
  assert.deepEqual(await readdir(root), []);
  await new Promise((resolve) => old.close(resolve));
  const savedRooms = join(root, 'servers', '127.0.0.1-' + port, 'rooms');
  await mkdir(savedRooms, {recursive:true});
  const [first,second] = await Promise.all([openAutomatic(origin,root),openAutomatic(origin,root)]);
  assert.equal(first, origin);
  assert.equal(second, origin);
  assert.deepEqual((await readdir(join(root, 'servers'))).sort(), ['0.0.0.0-' + port, '127.0.0.1-' + port]);
  const response = await fetch(origin + '/api/rooms', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'});
  assert.equal(response.status, 201);
  const {code} = await response.json();
  assert.equal(JSON.parse(await readFile(join(savedRooms, code + '.json'), 'utf8')).code, code);
  assert.equal(await stopService(origin, join(root, 'another-profile-folder')), false);
  assert.equal(await stopService(alias, root), true);
  assert.equal(await openAutomatic(alias, root), alias);
  assert.equal((await (await fetch(alias + '/api/rooms/' + code)).json()).code, code);
});

test('两个独立命令通过不同本机地址冷启动时共用同一个 IPv4 服务', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'textdesk-launch-'));
  const portProbe = createServer();
  const ready = once(portProbe, 'listening');
  portProbe.listen(0, '127.0.0.1');
  await ready;
  const port = portProbe.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const alias = 'http://localhost:' + port;
  await new Promise((resolve) => portProbe.close(resolve));
  t.after(async () => { await stopService(origin,root); await rm(root,{recursive:true,force:true}); });
  // Delay only a second service entry point. Ordinary client processes and
  // the winning server start normally, so a caller can immediately stop it.
  const hook = join(root, 'observe.mjs');
  await writeFile(hook, `
    import {open, writeFile} from 'node:fs/promises';
    import {join} from 'node:path';
    import {setTimeout as delay} from 'node:timers/promises';
    if (process.env.TEXTDESK_SERVICE_ID && process.argv[1]?.endsWith('server.js')) {
      await writeFile(join(process.env.PROBE_DIRECTORY, 'boot-' + process.pid), process.env.HOST);
      try { await (await open(join(process.env.PROBE_DIRECTORY,'first'), 'wx')).close(); }
      catch (error) { if (error.code !== 'EEXIST') throw error; await delay(550); }
    }`);
  const mod = new URL('../terminal/local-service.js', import.meta.url).href;
  const src = 'import {openService} from ' + JSON.stringify(mod) + ';await openService(process.argv[1],process.argv[2]);';
  const env = {...process.env, PROBE_DIRECTORY:root, NODE_OPTIONS:'--import=' + pathToFileURL(hook).href};
  const run = (url) => promisify(execFile)(process.execPath,['--input-type=module','-e',src,url,root],{env,timeout:10000});
  await Promise.all([run(origin),run(alias)]);
  const ids = await Promise.all([origin, alias].map(async (url) => (await (await fetch(url + '/health')).json()).instance));
  assert.ok(ids[0]);
  assert.equal(ids[0], ids[1]);
  assert(await stopService(origin,root));
  await delay(650);
  const boots = (await readdir(root)).filter((name) => name.startsWith('boot-'));
  assert.equal(boots.length, 1);
  assert.equal(await readFile(join(root, boots[0]), 'utf8'), '0.0.0.0');
  await assert.rejects(fetch(origin + '/health'));
});

test('其他程序占用指定端口时，自动开房不会改用其他地址', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'textdesk-occupied-'));
  const other = createServer((req,res) => { res.writeHead(404); res.end(); });
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  const port = other.address().port;
  const origin = 'http://127.0.0.1:' + port;
  t.after(async () => { await new Promise((resolve) => other.close(resolve)); await rm(root,{recursive:true,force:true}); });
  await assert.rejects(openAutomatic(origin, root), new RegExp('无法启动本机服务.*端口 ' + port));
  assert.deepEqual(await readdir(join(root, 'servers')), ['0.0.0.0-' + port]);
  assert.equal((await fetch(origin + '/health')).status, 404);
  assert.equal(await stopService(origin, root), false);
});

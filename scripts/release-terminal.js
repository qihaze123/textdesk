import { spawnSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withFileLock } from '../terminal/file-lock.js';
import { compareVersions, releaseBytes, verifyRelease } from '../terminal/update.js';

const root = fileURLToPath(new URL('../', import.meta.url));
try {
  if (!process.argv[2] || process.argv.length !== 3) throw Error('用法：npm run release:terminal -- 发布目录');
  const home = resolve(process.argv[2]), output = join(home, 'public'), archives = join(output,'terminal');
  const pkg = JSON.parse(readFileSync(join(root,'package.json')));
  const key = readFileSync(join(home,'release-key.pem'));
  mkdirSync(archives, {recursive:true});
  const stage = mkdtempSync(join(home, '.release-'));
  try {
    const npm = process.env.npm_execpath;
    const args = ['pack','--offline','--ignore-scripts','--pack-destination',stage];
    const pack = spawnSync(npm ? process.execPath : 'npm', npm ? [npm,...args] : args, {cwd:root, encoding:'utf8'});
    if (pack.error || pack.status !== 0) throw Error(pack.error?.message || pack.stderr);
    const filename = pkg.name + '-' + pkg.version + '.tgz';
    const archive = readFileSync(join(stage, filename));
    const release = {name:pkg.name, version:pkg.version, size:archive.length, sha256:createHash('sha256').update(archive).digest('hex')};
    release.signature = sign(null, releaseBytes(release), key).toString('base64');
    verifyRelease(release, pkg);
    const latest = join(output, 'latest.json');
    withFileLock(home, 'publish', () => {
      if (existsSync(latest)) {
        const previous = JSON.parse(readFileSync(latest));
        verifyRelease(previous, pkg);
        if (compareVersions(previous.version, release.version) > 0) throw Error('发布版本低于频道当前版本。');
        if (previous.version === release.version && previous.sha256 !== release.sha256) throw Error('同一版本已有不同内容，请先提高版本号。');
      }
      const target = join(archives, filename);
      if (existsSync(target)) {
        if (!readFileSync(target).equals(archive)) throw Error('版本包已存在且内容不同。');
      } else linkSync(join(stage, filename), target);
      writeFileSync(join(stage, 'latest.json'), JSON.stringify(release) + '\n');
      renameSync(join(stage, 'latest.json'), latest);
    });
    console.log('已发布 textdesk ' + pkg.version + ' · ' + pkg.textdeskUpdate.url);
  } finally { rmSync(stage,{recursive:true,force:true}); }
} catch (error) { console.error(error.message); process.exitCode = 1; }

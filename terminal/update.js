import { spawnSync } from 'node:child_process';
import { createHash, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withFileLock } from './file-lock.js';

const packageFile = fileURLToPath(new URL('../package.json', import.meta.url));
const maxArchive = 32 * 1024 * 1024;
const numericVersion = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;

export function compareVersions(a, b) {
  if (!numericVersion.test(a) || !numericVersion.test(b)) throw Error('更新版本号无效。');
  const other = b.split('.').map(Number);
  return a.split('.').map((n,i) => Number(n) - other[i]).find(Boolean) ?? 0;
}

export function releaseBytes({name, version, size, sha256}) {
  return Buffer.from(JSON.stringify([name, version, size, sha256]));
}

export function verifyRelease(release, pkg) {
  if (release?.name !== pkg.name || typeof release.version !== 'string' || !numericVersion.test(release.version) ||
      !Number.isSafeInteger(release.size) || release.size < 1 || release.size > maxArchive ||
      !/^[a-f0-9]{64}$/.test(release.sha256) || typeof release.signature !== 'string' ||
      !verify(null, releaseBytes(release), pkg.textdeskUpdate.publicKey, Buffer.from(release.signature,'base64'))) {
    throw Error('更新清单签名或内容校验失败。');
  }
}

async function download(url, limit) {
  let response;
  try {
    response = await fetch(url, {redirect:'error', cache:'no-store', signal:AbortSignal.timeout(30000)});
    if (!response.ok) throw Error('HTTP ' + response.status);
    let size = 0;
    const pieces = [];
    for await (const part of response.body) {
      size += part.byteLength;
      if (size > limit) throw Error('内容超出大小限制');
      pieces.push(part);
    }
    return Buffer.concat(pieces);
  } catch (error) {
    throw Error('无法完整读取更新地址 ' + url + '（' + error.message + '）。检查网络后重试 textdesk update。');
  }
}

export function installPrefix(root, platform = process.platform) {
  const path = platform === 'win32' ? win32 : posix;
  const modules = path.dirname(root);
  if (path.basename(root) !== 'text-collab-terminal' || path.basename(modules) !== 'node_modules') return null;
  const parent = path.dirname(modules);
  if (platform === 'win32') return existsSync(path.join(parent,'textdesk.cmd')) ? parent : null;
  return path.basename(parent) === 'lib' ? path.dirname(parent) : null;
}

export async function updateTerminal() {
  const pkg = JSON.parse(readFileSync(packageFile));
  const root = dirname(packageFile), prefix = installPrefix(root);
  const manifest = new URL(pkg.textdeskUpdate.url);
  if (!prefix) throw Error('请先安装独立命令：npm install -g "' + new URL('textdesk.tgz', manifest).href + '"');
  let release;
  const raw = await download(manifest, 4096);
  try { release = JSON.parse(raw); } catch { throw Error('更新地址返回了无效清单。'); }
  verifyRelease(release, pkg);
  const version = () => JSON.parse(readFileSync(packageFile)).version;
  const current = version();
  if (compareVersions(release.version, current) <= 0) {
    return '当前 textdesk ' + current + (release.version === current ? ' 已是最新版。' : ' 高于更新频道版本 ' + release.version + '。');
  }
  const name = release.name + '-' + release.version + '.tgz';
  const archive = await download(new URL('terminal/' + name, manifest), release.size);
  if (archive.length !== release.size || createHash('sha256').update(archive).digest('hex') !== release.sha256) {
    throw Error('安装包校验失败，当前版本已保留。请稍后重试 textdesk update。');
  }
  const stage = mkdtempSync(join(tmpdir(), 'textdesk-update-'));
  try {
    const file = join(stage, name);
    writeFileSync(file, archive, {mode:0o600});
    return withFileLock(dirname(root), 'textdesk-update', () => {
      const before = version();
      if (compareVersions(release.version, before) <= 0) return '当前已安装 textdesk ' + before + '。';
      const windows = process.platform === 'win32';
      const npm = windows ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : null;
      const args = ['install', '--global', '--prefix', prefix, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', file];
      const result = spawnSync(windows ? process.execPath : 'npm', npm ? [npm,...args] : args,
        {cwd:stage, encoding:'utf8', stdio:['ignore','pipe','pipe']});
      if (result.error || result.status !== 0) throw Error('npm 安装失败：' + (result.error?.message || result.stderr.trim()));
      if (version() !== release.version) throw Error('安装后的版本与更新清单不一致，请重新安装。');
      return 'textdesk 已从 ' + before + ' 升级到 ' + release.version + '。';
    });
  } finally { rmSync(stage, {recursive:true, force:true}); }
}

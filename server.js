import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { archivePage, archiveResult } from './room-history.js';
import { deviceHistory } from './device-history.js';
import { GameError, Room } from './room.js';
import { roomWriter } from './room-writer.js';
import { restoreRotation } from './prompt-rotation.js';
import { drawPrompt } from './public/prompts.js';
import { seatUnavailable } from './public/invite.js';
import { verifyRelease } from './terminal/update.js';

const projectRoot = fileURLToPath(new URL('./', import.meta.url));
const publicRoot = join(projectRoot, 'public');
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const {name:terminalName, version:terminalVersion} = pkg;
const terminalArchive = '/terminal/' + terminalName + '-' + terminalVersion + '.tgz';
const terminalArchivePath = /^\/terminal\/text-collab-terminal-\d+\.\d+\.\d+\.tgz$/;
const archiveDirectory = process.env.TEXTDESK_ARCHIVE_DIR;
const releasePublicDirectory = process.env.TEXTDESK_RELEASE_DIR && resolve(process.env.TEXTDESK_RELEASE_DIR, 'public');
const serviceInstance = process.env.TEXTDESK_SERVICE_ID;
const serviceState = process.env.TEXTDESK_SERVICE_STATE;
const roomRoot = resolve(process.env.DATA_DIR || fileURLToPath(new URL('./data/', import.meta.url)));
const syncDevices = deviceHistory(roomRoot);
const rooms = new Map();
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/rules.js', ['rules.js', 'text/javascript; charset=utf-8']],
  ...['history', 'browser-history', 'history-view', 'review', 'invite', 'entry-request', 'edit-outbox', 'room-edit-journal', 'composer', 'input-words', 'reading-hint', 'xiaohe-keys', 'device-sync', 'browser-sync', 'practice-save'].map((name) => ['/' + name + '.js', [name + '.js', 'text/javascript; charset=utf-8']]),
  ['/practice.js', ['practice.js', 'text/javascript; charset=utf-8']],
  ['/prompts.js', ['prompts.js', 'text/javascript; charset=utf-8']],
  ['/long-prompts.js', ['long-prompts.js', 'text/javascript; charset=utf-8']],
  ['/material-sources.txt', ['material-sources.txt', 'text/plain; charset=utf-8']],
  ['/awards.js', ['awards.js', 'text/javascript; charset=utf-8']],
  ['/session-labels.js', ['session-labels.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']]
]);
const assetCache = new Map();
const compress = promisify(gzip);
async function staticAsset(name) {
  const path = join(publicRoot, name);
  const { mtimeMs, size } = await stat(path);
  const old = assetCache.get(name);
  if (old?.mtimeMs === mtimeMs && old.size === size) return old.ready;
  const ready = readFile(path).then((bytes) => {
    const digest = createHash('sha256').update(bytes).digest();
    return { bytes, tag:'W/"' + digest.toString('base64url') + '"', integrity:'sha256-' + digest.toString('base64') };
  });
  assetCache.set(name, { mtimeMs, size, ready });
  try { return await ready; } catch (error) { assetCache.delete(name); throw error; }
}

let preparedWorker;
async function offlineWorker() {
  const files = await Promise.all([...assets].map(async ([path, [name]]) => [path, (await staticAsset(name)).integrity]));
  const manifest = JSON.stringify(Object.fromEntries(files));
  const script = (await staticAsset('offline-worker.js')).bytes;
  const digest = createHash('sha256').update(manifest).update(script).digest('hex').slice(0, 24);
  return 'const cacheName = "textdesk-practice-' + digest + '";\nconst publicFiles = ' + manifest + ';\n' + script;
}
function acceptsGzip(value = '') {
  return value.split(',').some((entry) => {
    const [name, quality] = entry.trim().toLowerCase().split(/\s*;\s*q=/);
    return name === 'gzip' && (quality === undefined || Number(quality) > 0);
  });
}

const roomCode = /^[a-z0-9]{10}$/;
const day = 24 * 60 * 60_000;
const throttle = new Map();
const writes = roomWriter(writeRoom, (code, pending) => rooms.get(code)?.storageStatus(pending));
let packing;
let waitingEntries = 0;

mkdirSync(roomRoot, { recursive: true, mode: 0o700 });
let rotation = restoreRotation(roomRoot);
const selectPrompt = (mode, count, difficulty) => drawPrompt(rotation, mode, count, difficulty);

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function packInstalledTerminal(destination) {
  await mkdir(archiveDirectory, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(archiveDirectory, 'pack-'));
  const npm = process.env.npm_execpath || (process.platform === 'win32'
    ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : '');
  try {
    // The installed package includes the service, so it can also share an installer.
    await promisify(execFile)(npm ? process.execPath : 'npm', [...(npm ? [npm] : []),
      'pack', '--offline', '--ignore-scripts', '--pack-destination', temporary], {
      cwd: projectRoot, timeout: 10000, env: { ...process.env, npm_config_cache: join(temporary, 'cache') }
    });
    await rename(join(temporary, basename(destination)), destination);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function readTerminalArchive(path) {
  if (releasePublicDirectory) {
    try { return await readFile(join(releasePublicDirectory, 'terminal', basename(path))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  try { return await readFile(join(publicRoot, path.slice(1))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!archiveDirectory) throw new GameError('未找到该版本的终端安装包。', 404);
  const destination = join(archiveDirectory, basename(path));
  try { return await readFile(destination); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (path !== terminalArchive) throw new GameError('未找到该版本的终端安装包。', 404);
  packing ??= packInstalledTerminal(destination).finally(() => { packing = null; });
  try { await packing; }
  catch {
    throw new GameError('本机暂时无法准备终端安装包，请检查 npm 是否可用。', 503);
  }
  return readFile(destination);
}

async function publishedTerminal() {
  if (!releasePublicDirectory) throw new GameError('这台服务没有配置终端更新频道。', 404);
  try {
    const content = await readFile(join(releasePublicDirectory, 'latest.json'));
    const release = JSON.parse(content);
    verifyRelease(release, pkg);
    return {content, archive:'/terminal/' + release.name + '-' + release.version + '.tgz'};
  } catch {
    throw new GameError('暂时无法读取已签名的终端更新，请稍后重试。', 503);
  }
}

function writeRoom(data) {
  archiveResult(roomRoot, data);
  const filename = join(roomRoot, data.code + '.json');
  const next = filename + '.new';
  writeFileSync(next, JSON.stringify(data), { mode: 0o600 });
  renameSync(next, filename);
  // The current room and the service's next selection are committed in the same write.
  if (data.promptRotation?.sequence > rotation.sequence) rotation = data.promptRotation;
}

function getRoom(code) {
  let room = rooms.get(code);
  if (room && (room.clients.size || room.entryListeners.size || writes.has(code) || Date.now() - room.data.updatedAt < day)) return room;
  if (room) {
    clearTimeout(room.timer);
    rooms.delete(code);
  }
  try {
    const data = JSON.parse(readFileSync(join(roomRoot, code + '.json'), 'utf8'));
    if (data.phase === 'results' && data.historyLast !== data.number) writes.save(data);
    room = new Room(data, writes.save, true, selectPrompt);
    rooms.set(code, room);
    room.storageStatus(writes.waiting(code));
    return room;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function entryDigest(key, scope) {
  if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) throw new GameError('无法识别这次房间申请，请重新提交。', 400);
  return createHash('sha256').update(scope + ':' + key).digest('hex');
}

function createRoom(input, digest) {
  // The same private request finds its room after restart without a second index
  // that could get out of sync with the room file. Collisions preserve both rooms.
  for (let index = 0; ; index++) {
    const code = digest ? createHash('sha256').update(digest + ':' + index).digest('hex').slice(0, 10) : randomBytes(5).toString('hex');
    const existing = getRoom(code);
    if (!existing) {
      const { room, member } = Room.create(code, input, writes.save, selectPrompt, digest);
      rooms.set(code, room);
      return {status:201, code, token:member.token};
    }
    if (digest && existing.data.creationRequest === digest) {
      const creator = existing.data.members.find((m) => m.entryRequest === digest);
      if (!creator) throw new GameError('原房间的创建身份已过期，可用会话编号 ' + code + ' 重新加入。', 410);
      return {status:200, code, token:creator.token};
    }
  }
}

function limit(key, max, ms) {
  const now = Date.now();
  let bucket = throttle.get(key);
  if (!bucket || now >= bucket.until) {
    bucket = { uses: 0, until: now + ms };
    throttle.set(key, bucket);
  }
  return ++bucket.uses <= max;
}

const cleanTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of throttle) if (now >= bucket.until) throttle.delete(key);
  for (const [key, room] of rooms) {
    if (!room.clients.size && !room.entryListeners.size && !writes.has(key) && now - room.data.updatedAt >= day) {
      clearTimeout(room.timer);
      rooms.delete(key);
    }
  }
}, 60_000);
cleanTimer.unref();

async function body(req, limit = 48 * 1024) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw new GameError('请用网页提交操作。', 415);
  }
  if (Number(req.headers['content-length']) > limit) throw new GameError('这段输入太长了。', 413);
  let value = '';
  let bytes = 0;
  req.setEncoding('utf8');
  for await (const chunk of req) {
    value += chunk;
    bytes += Buffer.byteLength(chunk);
    if (bytes > limit) throw new GameError('这段输入太长了。', 413);
  }
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError();
    return parsed;
  } catch {
    throw new GameError('无法读取这次操作。', 400);
  }
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function stream(res, room, member, compact) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const stop = room.connect(member, (event) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength > 1_000_000) {
      res.destroy();
      return;
    }
    const packet = !compact && event.type === 'progress' ? { type: 'state', state: room.snapshot(member) } : event;
    const frame = 'data: ' + JSON.stringify(packet) + '\n\n';
    if (event.type === 'removed') res.end(frame);
    else res.write(frame);
  });
  const ping = setInterval(() => res.write(': 还在线\n\n'), 15_000);
  res.once('close', () => {
    clearInterval(ping);
    stop();
  });
}

function sendEntry(res, room, previous) {
  const current = room.entryInfo();
  if (previous !== current.availability || waitingEntries >= 256 || room.entryListeners.size >= 64) return json(res, 200, current);
  const timer = setTimeout(() => reply(room.entryInfo()), 20_000);
  function changed(next) {
    if (next.availability !== previous) reply(next);
  }
  function stop() {
    if (!room.entryListeners.delete(changed)) return;
    clearTimeout(timer);
    res.off('close', stop);
    waitingEntries--;
  }
  function reply(next) {
    stop();
    if (!res.destroyed) json(res, 200, next);
  }
  waitingEntries++;
  room.entryListeners.add(changed);
  res.once('close', stop);
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'");
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://game.local');
    const method = req.method;
    if (pathname === '/offline-worker.js' && (method === 'GET' || method === 'HEAD')) {
      preparedWorker ??= offlineWorker().catch((error) => { preparedWorker = null; throw error; });
      const script = await preparedWorker;
      res.writeHead(200, { 'Content-Type':'text/javascript; charset=utf-8', 'Cache-Control':'no-cache' });
      return res.end(method === 'HEAD' ? undefined : script);
    }
    if (pathname === '/latest.json' && (method === 'GET' || method === 'HEAD')) {
      const {content} = await publishedTerminal();
      res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store', 'Content-Length':content.length});
      return res.end(method === 'HEAD' ? undefined : content);
    }
    if (pathname === '/textdesk.tgz' && (method === 'GET' || method === 'HEAD')) {
      const archive = releasePublicDirectory ? (await publishedTerminal()).archive : terminalArchive;
      res.writeHead(302, { Location:archive, 'Cache-Control':'no-store' });
      return res.end();
    }
    if (method === 'GET' && pathname === '/health') {
      const waiting = writes.failures;
      return json(res, 200, { ok: true, service: 'textdesk', version: terminalVersion, entryRetry:true,
        ...(waiting && { pendingRoomWrites:waiting }), ...(serviceInstance && { instance: serviceInstance }) });
    }
    if (method === 'GET' && pathname === '/terminal-info') {
      await readTerminalArchive(terminalArchive);
      return json(res, 200, { archive: terminalArchive });
    }
    const entryMethod = method === 'POST' || method === 'PUT';
    if (entryMethod && !sameOrigin(req)) throw new GameError('请从当前网页操作。', 403);

    const device = /^\/api\/device\/(start|join|code|leave|missing|push|pull|handoffs|send|receive|withdraw)$/.exec(pathname);
    if (method === 'POST' && device) {
      const op = device[1], publicAction = ['start','join'].includes(op);
      if (publicAction && !limit('device:' + op + ':' + req.socket.remoteAddress, 20, 60_000))
        throw new GameError('配对请求过于频繁，请稍后再试。', 429);
      const input = await body(req, ['push','send'].includes(op) ? 256 * 1024 : 48 * 1024);
      return json(res, 200, await syncDevices(op, req.headers.authorization, input));
    }
    if (entryMethod && pathname === '/api/rooms') {
      if (!limit('create:' + req.socket.remoteAddress, 25, 60_000)) {
        throw new GameError('创建请求过于频繁，请稍后再试。', 429);
      }
      const payload = await body(req);
      const {status, code, token} = createRoom(payload, method === 'PUT' ? entryDigest(payload.attempt, 'create') : null);
      return json(res, status, {code, token});
    }

    const api = /^\/api\/rooms\/([^/]+)(?:\/(join|events|actions|history))?$/.exec(pathname);
    if (api && roomCode.test(api[1])) {
      const room = getRoom(api[1]);
      if (!room) throw new GameError('未找到会话。请检查会话编号或邀请链接。', 404);
      const endpoint = api[2];
      if (method === 'GET' && !endpoint) {
        return sendEntry(res, room, searchParams.get('waitFor'));
      }
      if (entryMethod && endpoint === 'join') {
        if (!limit('join:' + api[1] + ':' + req.socket.remoteAddress, 36, 60_000)) {
          throw new GameError('加入请求过于频繁，请稍后再试。', 429);
        }
        const input = await body(req);
        const digest = method === 'PUT' ? entryDigest(input.attempt, 'join:' + api[1]) : null;
        const watch = Boolean(input.watch);
        if (digest) {
          const member = room.data.members.find((m) => m.entryRequest === digest);
          if (member) {
            if (member.enteredAsViewer !== watch) throw new GameError('这次申请对应另一种入房身份。', 409);
            return json(res, 200, {code:api[1], token:member.token});
          }
          const ledger = room.data.entryLedger;
          if ((input.generation ?? 0) !== (ledger?.generation ?? 0) || ledger?.retired.includes(digest)) {
            throw new GameError('这次入房申请已过期，请重新选择身份。', 410);
          }
        }
        if (input.requireSeat === true && !input.watch) {
          const reason = seatUnavailable({phase:room.data.phase, occupied:room.seated.length});
          if (reason) throw new GameError(reason, 409);
        }
        const member = room.add(input.nickname, watch, false, digest);
        return json(res, 201, { code: api[1], token: member.token });
      }
      if ((method === 'GET' && ['events', 'history'].includes(endpoint)) || (method === 'POST' && endpoint === 'actions')) {
        const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1];
        const member = token && room.find(token);
        if (!member) throw new GameError('会话凭据已失效，请重新加入。', 401);
        if (endpoint === 'history') {
          const before = Number(searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
          if (!Number.isSafeInteger(before) || before < 1) throw new GameError('历史页码无效。', 400);
          const history = await archivePage(roomRoot, room.data, before, member.id);
          room.requireMember(member);
          return json(res, 200, history);
        }
        if (endpoint === 'events') {
          if ((room.clients.get(member.id)?.size ?? 0) >= 4) throw new GameError('此成员连接的页面数量过多。', 429);
          return stream(res, room, member, searchParams.get('v') === '2');
        }
        if (!limit('action:' + member.id, 150, 3000)) throw new GameError('输入太快，请稍等一下。', 429);
        const command = await body(req);
        room.command(member, command);
        const quiet = ['draft', 'cheer', 'edit-batch'].includes(command.type);
        return json(res, 200, quiet ? {} : { state: room.snapshot(member) });
      }
    }

    const download = terminalArchivePath.test(pathname);
    const entry = assets.get(/^\/(practice|history)\/?$/.test(pathname) ? '/' : pathname) ??
      (/^\/r\/[a-z0-9]{10}\/?$/i.test(pathname) ? assets.get('/') : null);
    if ((method === 'GET' || method === 'HEAD') && (entry || download)) {
      const type = download ? 'application/gzip' : entry[1];
      let data;
      if (download) data = await readTerminalArchive(pathname);
      else {
        const asset = await staticAsset(entry[0]);
        res.setHeader('ETag', asset.tag);
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Cache-Control', 'no-cache');
        const validators = (req.headers['if-none-match'] ?? '').split(',').map((v) => v.trim().replace(/^W\//, ''));
        if (validators.includes('*') || validators.includes(asset.tag.slice(2))) {
          res.writeHead(304);
          return res.end();
        }
        data = asset.bytes;
        if (data.length >= 1024 && acceptsGzip(req.headers['accept-encoding'])) {
          asset.gzip ??= compress(data).catch((error) => { delete asset.gzip; throw error; });
          data = await asset.gzip;
          res.setHeader('Content-Encoding', 'gzip');
        }
      }
      res.writeHead(200, { 'Content-Type': type,
        'Cache-Control': download ? 'public, max-age=31536000, immutable' : 'no-cache', 'Content-Length': data.length });
      return res.end(method === 'HEAD' ? undefined : data);
    }
    if (pathname.startsWith('/api/')) return json(res, 404, { error: '未找到会话或操作。' });
    res.writeHead(302, { Location: '/' });
    res.end();
  } catch (error) {
    if (res.headersSent || res.destroyed) return res.destroy();
    if (error instanceof GameError) return json(res, error.status, { error: error.message });
    console.error(error);
    return json(res, 500, { error: '服务暂时不可用，请稍后再试。' });
  }
});

const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || new URL(pkg.textdeskUpdate.url).port || 3270);
server.listen(port, host, () => {
  const label = host === '0.0.0.0' ? 'localhost' : host.includes(':') ? '[' + host + ']' : host;
  const origin = 'http://' + label + ':' + server.address().port;
  if (serviceInstance && serviceState) {
    const temporary = serviceState + '.' + serviceInstance;
    writeFileSync(temporary, JSON.stringify({ id: serviceInstance, pid: process.pid, origin, roomRoot }), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, serviceState);
  }
  console.log('文本协作台 · ' + origin);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  server.close(async () => {
    if (await writes.drain()) process.exit(0);
    console.error('仍有房间数据未能写入磁盘。');
    process.exit(1);
  });
  server.closeAllConnections();
});

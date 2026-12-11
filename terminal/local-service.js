import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { withServiceLock } from './file-lock.js';

const entry = fileURLToPath(new URL('../server.js', import.meta.url));
const {version, textdeskUpdate} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const servicePort = new URL(textdeskUpdate.url).port || '3270';
const loopback = 'http://127.0.0.1:' + servicePort;
const networking = () => Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
  (addresses ?? []).filter(({ internal }) => !internal).map((address) => ({ name, ...address })));
const privateAddress = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
const virtualInterface = /^(?:tun|utun|tap|wg|docker|veth|virbr|tailscale|bridge)/i;

export function localOrigin() {
  const address = networking().find(({ name, address, family }) =>
    family === 'IPv4' && privateAddress.test(address) && !virtualInterface.test(name))?.address;
  return address ? 'http://' + address + ':' + servicePort : loopback;
}

function localEndpoint(origin) {
  const url = new URL(origin);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'http:' || !(
    host === 'localhost' || host === '::1' || /^127\./.test(host) ||
    networking().some(({ address }) => host === address)
  )) return null;
  return { host, port: url.port || '80' };
}

async function identify(origin, signal, timeoutMs = 800) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const request = { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  try {
    const response = await fetch(origin + '/health', request);
    if (!response.ok) return null;
    const health = await response.json();
    if (health.ok === true && health.service === 'textdesk') return health;
    if (health.ok !== true) return null;
    const legacy = await fetch(origin + '/terminal-info', request);
    if (legacy.ok && /^\/terminal\/text-collab-terminal-\d+\.\d+\.\d+\.tgz$/.test((await legacy.json()).archive)) {
      return health;
    }
  } catch {
    signal?.throwIfAborted();
  }
  return null;
}

const serviceDirectory = (root, { host, port }) => join(root, 'servers', host.replaceAll(':', '_') + '-' + port);
const bindEndpoint = ({ host, port }) => ({ host: host.includes(':') ? host : '0.0.0.0', port });

async function readInstance(directory) {
  try { return JSON.parse(await readFile(join(directory, 'instance.json'), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function storageDirectory(directory, legacy, port) {
  // Reuse the same rooms on subsequent starts, even if the client uses another address.
  const roomRoot = (await readInstance(directory))?.roomRoot;
  if (typeof roomRoot === 'string' && basename(roomRoot) === 'rooms') {
    const saved = dirname(roomRoot);
    if (dirname(saved) === resolve(directory, '..') && basename(saved).endsWith('-' + port)) return saved;
  }
  return existsSync(join(legacy, 'rooms')) ? legacy : directory;
}

export async function openAutomatic(base, root, signal) {
  const endpoint = localEndpoint(base);
  if (!endpoint) throw new Error('自动开房需要本机地址。');
  const service = await identify(base, signal) ?? await startLocal(base, endpoint, root, signal);
  if (service.version !== version) {
    throw new Error('端口 ' + endpoint.port + ' 上的文本协作台版本与终端不同。请更新后重试。');
  }
  return base;
}

export async function openService(configured, root, signal) {
  if (!configured) return openAutomatic(localOrigin(), root, signal);
  const preferred = configured;
  const endpoint = localEndpoint(preferred);
  if (await identify(preferred, signal, endpoint ? 800 : 4000)) return preferred;
  if (!endpoint) throw new Error('无法连接你的服务 ' + preferred + '，请检查地址或运行状态。');
  await startLocal(preferred, endpoint, root, signal);
  return preferred;
}

async function startLocal(preferred, endpoint, root, signal) {
  const bind = bindEndpoint(endpoint);
  const directory = serviceDirectory(root, bind);
  const legacy = serviceDirectory(root, endpoint);
  return withServiceLock(directory, async () => {
    const running = await identify(preferred, signal);
    if (running) return running;
    // Once spawned, wait for readiness even if the original window closes.
    // A second caller must not launch another process into the same port.
    const storage = await storageDirectory(directory, legacy, bind.port);
    const started = await launch(preferred, bind, storage, join(directory, 'instance.json'));
    signal?.throwIfAborted();
    return started;
  }, signal);
}

async function launch(preferred, {host, port}, directory, state) {
  const log = join(directory, 'server.log'), id = randomUUID();
  const output = openSync(log, 'a', 0o600);
  let child, failed = false;
  try {
    child = spawn(process.execPath, [entry], {
      detached: true, windowsHide: true, stdio: ['ignore', output, output],
      env: { ...process.env, HOST: host, PORT: port, DATA_DIR: join(directory, 'rooms'),
        TEXTDESK_SERVICE_ID: id, TEXTDESK_SERVICE_STATE: state,
        TEXTDESK_ARCHIVE_DIR: join(directory, 'terminal') }
    });
    child.once('error', () => { failed = true; });
    child.unref();
  } finally {
    closeSync(output);
  }
  let own = false;
  try {
    const deadline = Date.now() + 3500;
    while (Date.now() < deadline) {
      const service = await identify(preferred);
      if (service) { own = service.instance === id; return service; }
      if (failed || child.exitCode !== null || child.signalCode) break;
      await delay(75);
    }
    throw new Error('无法启动本机服务，请检查端口 ' + port + '，日志位于 ' + log + '。');
  } finally {
    // Another installation can own the same port but use a different state
    // directory. Retire only our unpublished child before returning its peer.
    if (!own && !failed && child.pid && child.exitCode === null && child.signalCode === null) {
      const ended = new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); });
      child.ref();
      if (child.kill('SIGTERM')) await ended;
      child.unref();
    }
  }
}

export async function stopService(configured, root) {
  const origin = configured ?? localOrigin();
  const endpoint = localEndpoint(origin);
  if (!endpoint) return false;
  const directories = new Set([serviceDirectory(root, bindEndpoint(endpoint)), serviceDirectory(root, endpoint)]);
  for (const directory of directories) {
    if (!existsSync(directory)) continue;
    if (await withServiceLock(directory, () => stopOwned(origin, endpoint.port, directory))) return true;
  }
  return false;
}

async function stopOwned(origin, port, directory) {
  const state = await readInstance(directory);
  if (!state || !Number.isSafeInteger(state.pid) || state.pid < 1 || typeof state.id !== 'string' || !state.id) return false;
  // A stale process ID must never stop another local process.
  for (const target of new Set([origin, state.origin])) {
    if (!target || localEndpoint(target)?.port !== port || (await identify(target))?.instance !== state.id) continue;
    try { process.kill(state.pid, 'SIGTERM'); }
    catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
    // The service may still be flushing room data after its listening socket closes.
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      try { process.kill(state.pid, 0); }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
      await delay(50);
    }
    throw new Error('本机服务仍在退出，请检查房间存盘状态和服务日志。');
  }
  return false;
}

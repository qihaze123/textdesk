import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const sleeper = new Int32Array(new SharedArrayBuffer(4));

function fileLock(directory, key) {
  mkdirSync(directory, {recursive:true, mode:0o700});
  const token = randomUUID(), temporary = join(directory, '.owner-' + token);
  const base = join(directory, '.lock-' + key);
  let slot = base, acquired = false;
  writeFileSync(temporary, JSON.stringify({pid:process.pid, token}), {flag:'wx', mode:0o600});
  function claim() {
    for (;;) {
      try { linkSync(temporary, slot); acquired = true; return true; }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      let owner;
      try { owner = JSON.parse(readFileSync(slot, 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (!Number.isSafeInteger(owner.pid) || owner.pid < 1 || !/^[a-f0-9-]{36}$/.test(owner.token)) throw Error('本机存档锁无效。');
      const successor = base + '-' + owner.token, retired = successor + '.retired';
      if (existsSync(retired)) { slot = successor; continue; }
      try { process.kill(owner.pid, 0); }
      catch (error) {
        // Two processes can recover the same crashed writer. Both compete for
        // the same successor without unlinking each other's newly acquired lock.
        if (error.code === 'ESRCH') {
          try { linkSync(slot, retired); } catch (e) { if (e.code !== 'EEXIST') throw e; }
          slot = successor;
          continue;
        }
        if (error.code !== 'EPERM') throw error;
      }
      return false;
    }
  }
  function release() {
    try { if (acquired) unlinkSync(slot); } finally { unlinkSync(temporary); }
  }
  return {claim, release};
}

export function withFileLock(directory, key, operation) {
  const lock = fileLock(directory, key), deadline = Date.now() + 3000;
  try {
    while (!lock.claim()) {
      if (Date.now() >= deadline) throw Error('本机存档正忙，请稍后重试。');
      Atomics.wait(sleeper, 0, 0, 3);
    }
    return operation();
  } finally { lock.release(); }
}

export async function withServiceLock(directory, operation, signal) {
  signal?.throwIfAborted();
  const lock = fileLock(directory, 'service'), deadline = Date.now() + 15000;
  try {
    while (!lock.claim()) {
      if (Date.now() >= deadline) throw Error('本机服务正在切换，请稍后重试。');
      await delay(25, undefined, {signal});
    }
    return await operation();
  } finally { lock.release(); }
}

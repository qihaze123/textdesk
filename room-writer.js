import { setTimeout as wait } from 'node:timers/promises';
import { GameError } from './room.js';

// Each room keeps its latest state until an atomic write succeeds. One failing
// room backs off independently of the ordinary 100 ms batching for other rooms.
export function roomWriter(write, stateChanged, warn = (error) => console.error('暂时无法写入房间进度', error.code ?? error.message)) {
  const pending = new Map();
  let timer, due = Infinity;
  function schedule(at) {
    if (at >= due) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(flush, Math.max(0, at - Date.now()));
    timer.unref();
  }
  function succeeded(code) {
    const previous = pending.get(code);
    pending.delete(code);
    if (previous?.delay) stateChanged(code, false);
  }
  function failed(data, error) {
    const previous = pending.get(data.code);
    const delay = Math.min(5000, previous?.delay ? previous.delay * 2 : 250);
    const at = Date.now() + delay;
    pending.set(data.code, {data, at, delay});
    if (!previous?.delay) { warn(error); stateChanged(data.code, true); }
    schedule(at);
  }
  function flush(force = false) {
    clearTimeout(timer); due = Infinity;
    const now = Date.now();
    for (const [code, entry] of pending) {
      if (!force && entry.at > now) { schedule(entry.at); continue; }
      try { write(entry.data); }
      catch (error) { failed(entry.data, error); continue; }
      succeeded(code);
    }
  }
  function save(data, deferred = false, required = false) {
    const previous = pending.get(data.code);
    if (deferred) {
      if (previous) { previous.data = data; return; }
      const at = Date.now() + 100;
      pending.set(data.code, {data, at, delay:0});
      schedule(at);
      return;
    }
    try { write(data); }
    catch (error) {
      // A new identity or prompt must not be issued until it is durable. Its
      // caller rolls back the tentative state, so do not enqueue that state.
      if (required) {
        if (previous?.data === data) failed(data, error);
        else warn(error);
        throw new GameError('服务暂时无法存盘，请稍后重试。', 503);
      }
      failed(data, error);
      return;
    }
    succeeded(data.code);
  }
  async function drain(deadlineMs = 8000) {
    const deadline = Date.now() + deadlineMs;
    flush(true);
    while (pending.size && Date.now() < deadline) {
      await wait(Math.max(1, Math.min(250, deadline - Date.now())));
    }
    if (pending.size) flush(true);
    return pending.size === 0;
  }
  return {save, drain, has:(code) => pending.has(code), waiting:(code) => Boolean(pending.get(code)?.delay),
    get failures() { return [...pending.values()].filter((entry) => entry.delay).length; } };
}

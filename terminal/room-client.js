import { setTimeout as delay } from 'node:timers/promises';

export { inviteTarget } from '../public/invite.js';

export function serverOrigin(value) {
  let url;
  try { url = new URL(value); } catch { /* Use the same message for incomplete addresses. */ }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请输入完整的 HTTP 或 HTTPS 服务地址。');
  }
  return url.origin;
}

export async function roomRequest(origin, path, { data, token, signal, method, timeoutMs = 8000 } = {}) {
  const headers = {};
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  let response;
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    response = await fetch(origin + path, {
      method: method ?? (data === undefined ? 'GET' : 'POST'),
      headers, redirect: 'error', body: data === undefined ? undefined : JSON.stringify(data),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('无法连接协作服务，请检查服务地址和网络。');
  }
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) {
    const error = new Error(value?.error || '服务没有返回会话信息。');
    error.status = response.status;
    throw error;
  }
  return value;
}

export class RoomClient {
  controller = new AbortController();
  restarting = null;

  constructor({ origin, code, token, watch = false }, callbacks) {
    this.origin = origin;
    this.code = code;
    this.watch = watch;
    this.token = token;
    this.callbacks = callbacks;
    this.path = '/api/rooms/' + code;
  }

  request(type, fields) {
    return roomRequest(this.origin, this.path + '/actions', {
      data: { type, ...fields }, token: this.token, signal: this.controller.signal
    });
  }

  close() {
    this.controller.abort();
  }

  reconnect() {
    this.restarting?.abort();
  }

  async connect() {
    const lifetime = this.controller.signal;
    let retry = 450;
    while (!lifetime.aborted) {
      const attempt = new AbortController();
      this.restarting = attempt;
      const signal = AbortSignal.any([lifetime, attempt.signal]);
      let timer = setTimeout(() => attempt.abort(), 9000);
      try {
        const response = await fetch(this.origin + this.path + '/events?v=2', {
          headers: { Authorization: 'Bearer ' + this.token }, redirect: 'error', signal
        });
        if ([401, 404].includes(response.status)) {
          this.callbacks.expired(response.status);
          return;
        }
        if (!response.ok || !response.body) throw new Error('连接失败');
        let buffer = '';
        const decoder = new TextDecoder();
        for await (const chunk of response.body) {
          clearTimeout(timer);
          timer = setTimeout(() => attempt.abort(), 35000);
          buffer += decoder.decode(chunk, { stream: true });
          if (buffer.length > 1_000_000) throw new Error('会话消息过大');
          let edge;
          while ((edge = buffer.indexOf('\n\n')) >= 0) {
            const line = buffer.slice(0, edge);
            buffer = buffer.slice(edge + 2);
            if (!line.startsWith('data: ')) continue;
            this.callbacks.event(JSON.parse(line.slice(6)));
            retry = 450;
          }
        }
      } catch {
        // A new full snapshot is sent whenever the stream reconnects.
      } finally {
        clearTimeout(timer);
        attempt.abort();
        this.restarting = null;
      }
      if (lifetime.aborted) break;
      this.callbacks.offline();
      await delay(retry, undefined, { signal: lifetime }).catch(() => {});
      retry = Math.min(4500, Math.ceil(retry * 1.8));
    }
  }
}

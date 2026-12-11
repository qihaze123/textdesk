import { portableDraft, validateEntry } from './history.js';
import { difficultyNames } from './session-labels.js';

const batchSize = 24;
const encoder = new TextEncoder();
const validProof = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const samePoint = (a, b) => a?.cursor === b?.cursor && a?.proof === b?.proof;
function checkedHandoff(item) {
  if (!/^solo-[a-f0-9]{32}$/.test(item?.id) || typeof item.title !== 'string' || item.title.length > 240 ||
      /[\p{Cc}\p{Cf}]/u.test(item.title) || !Object.hasOwn(difficultyNames,item.difficulty) ||
      !Number.isSafeInteger(item.position) || !Number.isSafeInteger(item.total) || item.position < 0 ||
      item.total <= item.position || item.total > 8192 || !Number.isSafeInteger(item.sentAt) || item.sentAt < 0 ||
      item.sentAt > 8.64e15 || typeof item.mine !== 'boolean' || !validProof(item.version)) throw new Error('服务返回的待接单练无效。');
  const {id, title, difficulty, position, total, mine, sentAt, version} = item;
  return {id, title, difficulty, position, total, mine, sentAt, version};
}
export const handoffLabel = (item) => item.title + ' · ' + difficultyNames[item.difficulty] + ' · ' + item.position + '/' + item.total + ' 字符';
export const newHandoffs = (items) => items.filter((item) => !item.mine && !item.localId);
export async function deviceRequest(origin, operation, data = {}, token, signal) {
  const headers = { 'Content-Type':'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  let response;
  const timeout = AbortSignal.timeout(12_000);
  try {
    response = await fetch(origin + '/api/device/' + operation, { method:'POST', headers, body:JSON.stringify(data),
      signal:signal ? AbortSignal.any([signal, timeout]) : timeout, redirect:'error', cache:'no-store' });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error('暂时连不上同步服务，成绩已保存在本机。');
  }
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) {
    const error = new Error(response.status === 404 ? '这个服务还不支持设备同步，请使用新版服务地址。' :
      value?.error || '暂时无法同步，成绩已保存在本机。');
    error.status = response.status;
    throw error;
  }
  return value;
}

export class DeviceSync {
  known = new Set();
  constructor({journal, readLink, writeLink, request = deviceRequest}) {
    Object.assign(this, {journal, readLink, writeLink, request});
  }
  async enroll(origin, code) {
    if (this.readLink()) throw new Error('此设备已有同步关联。');
    const {token} = await this.request(origin, code === undefined ? 'start' : 'join', code === undefined ? {} : {code});
    if (!/^[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('服务没有返回有效的设备凭据。');
    const link = {origin,token};
    try {
      if (this.readLink()) throw new Error('此设备已在另一处关联。');
      this.writeLink(link);
    } catch (error) {
      await this.request(origin, 'leave', {}, token).catch(() => {});
      throw error;
    }
    return link;
  }
  async pair(origin) {
    const link = this.readLink() ?? await this.enroll(origin);
    return { ...await this.request(link.origin, 'code', {}, link.token), origin:link.origin };
  }
  async transfer(op, data = {}) {
    const link = this.readLink();
    if (!link) throw new Error('请先在「我的战绩 → 设备同步」关联自己的两台设备。');
    let result;
    try { result = await this.request(link.origin, op, data, link.token); }
    catch (error) {
      if (error.status === 404) throw new Error('这台服务还没有设备续练功能，请升级服务，或导出含待续单练的备份。');
      throw error;
    }
    if (this.readLink()?.token !== link.token) throw new Error('设备关联已变更，请重新打开设备同步。');
    return result;
  }
  async sendPractice(value) {
    const draft = portableDraft(value);
    const item = checkedHandoff((await this.transfer('send', {draft})).item);
    if (item.id !== draft.id) throw new Error('服务确认的单练编号不符。');
    return item;
  }
  async handoffs() {
    const link = this.readLink();
    const {items} = await this.transfer('handoffs');
    if (!Array.isArray(items) || items.length > 16) throw new Error('服务返回的待接单练列表有误。');
    const offered = items.map(checkedHandoff);
    if (!offered.length) return [];
    const local = await this.journal.receivedHandoffs(link.token.split('.')[0], offered.map((item) => item.version));
    if (this.readLink()?.token !== link.token) throw new Error('设备关联已变更，请刷新待接单练。');
    return offered.map((item,i) => local[i] ? {...item, localId:local[i]} : item);
  }
  async receivePractice(id, advertisedVersion) {
    const link = this.readLink();
    if (!advertisedVersion) advertisedVersion = (await this.handoffs()).find((item) => item.id === id)?.version;
    if (link?.token !== this.readLink()?.token) throw new Error('设备关联已变更，请刷新待接单练。');
    const data = await this.transfer('receive', {id});
    const draft = portableDraft(data.draft);
    if (draft.id !== id) throw new Error('接收的单练编号不符。');
    let version = data.version;
    if (version !== undefined && !validProof(version)) throw new Error('服务返回的单练版本无效。');
    // 1.35.0 did not include a revision in its read reply. Only acknowledge a
    // listed version if it stayed in place on both sides of that read.
    if (version === undefined && validProof(advertisedVersion)) {
      const after = (await this.handoffs()).find((item) => item.id === id);
      if (after?.version === advertisedVersion && after.position === draft.record.position) version = advertisedVersion;
    }
    if (link?.token !== this.readLink()?.token) throw new Error('设备关联已变更，请刷新待接单练。');
    const result = await this.journal.restoreDraft(draft);
    if (version) {
      try { await this.journal.markHandoff(link.token.split('.')[0], version, result.id); }
      catch { throw new Error('练习已保存在本机，接收标记未写入。可以安全地再接收一次。'); }
    }
    return result;
  }
  async withdrawPractice(item) {
    const result = await this.transfer('withdraw', {id:item.id,version:item.version});
    if (!result.removed) throw new Error('服务未确认移除操作，请刷新列表。');
  }
  async leave() {
    const link = this.readLink();
    if (!link) return;
    this.worker?.controller.abort();
    try { await this.request(link.origin, 'leave', {}, link.token); }
    catch (error) { if (error.status !== 401) throw error; }
    if (this.readLink()?.token === link.token) this.writeLink(null);
    this.known.clear();
  }
  async sync({verifyLegacy = false} = {}) {
    const link = this.readLink();
    if (!link) return null;
    if (this.worker?.token === link.token) {
      const active = this.worker;
      if (!verifyLegacy || active.verifyLegacy) return active.result;
      const result = await active.result;
      if (this.lastPoint?.proof === null && this.readLink()?.token === link.token) {
        const check = await this.sync({verifyLegacy:true});
        return {received:result.received + check.received, uploaded:result.uploaded + check.uploaded};
      }
      return result;
    }
    this.worker?.controller.abort();
    if (this.lastToken !== link.token) { this.known.clear(); this.lastToken = link.token; this.lastPoint = null; }
    const worker = {token:link.token, controller:new AbortController(), verifyLegacy:verifyLegacy || !this.lastPoint};
    this.worker = worker;
    worker.result = this.merge(link, worker.controller.signal, worker.verifyLegacy).finally(() => {
      if (this.worker === worker) this.worker = null;
    });
    return worker.result;
  }
  async merge(link, signal, verifyLegacy) {
    const verify = () => {
      signal.throwIfAborted();
      if (this.readLink()?.token !== link.token) throw new DOMException('关联已变更', 'AbortError');
    };
    const call = async (op, data) => {
      verify();
      const value = await this.request(link.origin, op, data, link.token, signal);
      verify();
      return value;
    };
    const groupId = link.token.split('.')[0];
    const saved = await this.journal.syncPoint(groupId);
    const empty = {cursor:0, proof:null};
    let point = saved && Number.isSafeInteger(saved.cursor) && saved.cursor >= 0 && (saved.proof === null || validProof(saved.proof)) ? saved : empty;
    if (!samePoint(this.lastPoint, point)) this.known.clear();
    this.lastPoint = point;
    let received = 0, uploaded = 0, supportsTiming = false;
    for (;;) {
      const page = await call('pull', {after:point.cursor, proof:point.proof});
      // A server predating proofs can still be reconciled on first use or a manual sync.
      const legacyReplay = page.proof === undefined && (verifyLegacy || point.proof !== null);
      verifyLegacy = false;
      if ((page.reset || legacyReplay) && point.cursor > 0) {
        this.known.clear();
        await this.journal.saveSyncPoint(groupId, empty);
        point = this.lastPoint = empty;
        continue;
      }
      if (page.reset || !Number.isSafeInteger(page.cursor) || page.cursor < point.cursor ||
          (page.more && page.cursor <= point.cursor) || (page.proof !== undefined && !validProof(page.proof)) ||
          !Array.isArray(page.rows)) throw new Error('服务返回的战绩页无效。');
      const rows = page.rows.map(validateEntry);
      supportsTiming = page.relayTiming === 1;
      if (rows.length) received += await this.journal.add(rows, true);
      verify();
      for (const row of rows) {
        this.known.add(row.id);
        if (row.relayPartial) this.known.add('timed:' + row.id);
      }
      const next = {cursor:page.cursor, proof:page.proof ?? null};
      if (!samePoint(point, next)) await this.journal.saveSyncPoint(groupId, next);
      point = this.lastPoint = next;
      if (!page.more) break;
    }
    const inventory = this.journal.syncInventory ? await this.journal.syncInventory(supportsTiming) : {ids:await this.journal.ids(),timed:[]};
    const timed = new Set(inventory.timed);
    const keyFor = (id) => timed.has(id) ? 'timed:' + id : id;
    const unknown = inventory.ids.filter((id) => !this.known.has(keyFor(id)));
    for (let i = 0; i < unknown.length; i += 200) {
      const group = unknown.slice(i, i + 200);
      const times = group.filter((id) => timed.has(id));
      const checked = await call('missing', {ids:group, ...(times.length && {timed:times})});
      if (!Array.isArray(checked.missing)) throw new Error('服务返回的战绩编号无效。');
      const missing = new Set(checked.missing);
      // Only cache presence within the prefix that the next pull can verify.
      if (samePoint(checked, point) || point.proof === null && checked.proof === undefined) {
        for (const id of group) if (!missing.has(id)) this.known.add(keyFor(id));
      }
      const needed = group.filter((id) => missing.has(id));
      for (let j = 0; j < needed.length; j += batchSize) {
        const rows = (await this.journal.rows(needed.slice(j, j + batchSize))).map(validateEntry);
        let batch = [], bytes = 0;
        const push = async () => {
          if (!batch.length) return;
          const result = await call('push', {rows:batch});
          uploaded += result.added;
          batch = []; bytes = 0;
        };
        for (const row of rows) {
          const size = encoder.encode(JSON.stringify(row)).length + 1;
          if (bytes + size > 240 * 1024) await push();
          batch.push(row); bytes += size;
        }
        await push();
      }
    }
    return { received, uploaded };
  }
}

export const syncLabel = (result) => result ? '已同步 · 取回 ' + result.received + ' 局，上传 ' + result.uploaded + ' 局。' : '尚未关联设备。';

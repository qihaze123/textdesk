import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { portableDraft, recoverRelayTime, validateEntry } from './public/history.js';
import { chars } from './public/rules.js';
import { GameError } from './room.js';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const emptyProof = digest('textdesk-history-prefix-v1');
function indexEntry(entries, seq, id, file, revision = '') {
  const proof = digest((entries.at(-1)?.proof ?? emptyProof) + ':' + seq + ':' + id + revision);
  entries.push({seq, id, file, proof});
}
function checkpoint(entry) {
  return {cursor:entry?.seq ?? 0, proof:entry?.proof ?? emptyProof};
}
const idPattern = /^[a-zA-Z0-9_-]{1,180}$/;
const authError = () => new GameError('此设备的关联已失效，请重新配对。', 401);
const codeError = () => new GameError('配对码无效或已过期，请在原设备生成新码。', 400);
async function atomicJson(path, value) {
  const temp = path + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(value), { flag:'wx', mode:0o600 });
    await rename(temp, path);
  } finally { await rm(temp, { force:true }); }
}

export function deviceHistory(root, now = Date.now) {
  const base = join(root, 'device-history'), locks = new Map(), indexes = new Map(), pairs = new Map();

  function locked(id, work) {
    const next = (locks.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    locks.set(id, next);
    return next.finally(() => { if (locks.get(id) === next) locks.delete(id); });
  }
  async function devices(id) {
    try { return JSON.parse(await readFile(join(base, id, 'devices.json'), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') throw authError(); throw e; }
  }
  async function enroll(id, list) {
    if (list.length >= 16) throw new GameError('同一份战绩最多关联 16 台设备。', 409);
    const secret = randomBytes(32).toString('base64url');
    await atomicJson(join(base, id, 'devices.json'), [...list, digest(secret)]);
    return { token:id + '.' + secret };
  }
  function expirePairs() {
    for (const [key, item] of pairs) if (item.until <= now()) pairs.delete(key);
  }
  function invalidate(owner) {
    for (const [key, item] of pairs) if (item.owner === owner) pairs.delete(key);
  }
  function issue(id, owner) {
    expirePairs(); invalidate(owner);
    let code;
    do { code = randomBytes(5).toString('hex').toUpperCase(); } while (pairs.has(digest(code)));
    const until = now() + 5 * 60_000;
    pairs.set(digest(code), { id, owner, until });
    return { code:code.slice(0,5) + '-' + code.slice(5), until };
  }
  async function joinDevice(input) {
    expirePairs();
    const code = String(input.code ?? '').replace(/[\s-]/g,'').toUpperCase();
    const key = digest(code), pair = pairs.get(key);
    if (!/^[A-F0-9]{10}$/.test(code) || !pair) throw codeError();
    return locked(pair.id, async () => {
      if (pair !== pairs.get(key) || pair.until <= now()) throw codeError();
      const list = await devices(pair.id);
      if (!list.includes(pair.owner)) throw codeError();
      const credentials = await enroll(pair.id, list);
      pairs.delete(key);
      return credentials;
    });
  }
  // The group lock also serializes send, read and removal across paired devices.
  // Keep these explicit transfers out of the automatic score-sync index.
  async function handoffs(op, id, input, owner) {
    const file = join(base, id, 'handoffs.json');
    let items;
    try { items = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; items = []; }
    const summary = ({draft, sender, sentAt, version}) => ({
      id:draft.id, title:draft.prompt.title, difficulty:draft.difficulty, position:draft.record.position,
      total:chars(draft.prompt.text).length, mine:sender === owner, sentAt, version
    });
    if (op === 'handoffs') return {items:items.map(summary).sort((a,b) => b.sentAt - a.sentAt || a.id.localeCompare(b.id))};
    if (op === 'send') {
      let draft;
      try { draft = portableDraft(input.draft); } catch (error) { throw new GameError(error.message,400); }
      const previous = items.find((item) => item.draft.id === draft.id);
      if (previous) {
        if (previous.sender !== owner || JSON.stringify(previous.draft.prompt) !== JSON.stringify(draft.prompt) ||
            previous.draft.difficulty !== draft.difficulty) throw new GameError('同编号的单练来自另一份存档，请先查看已发送的进度。',409);
        const old = previous.draft;
        if (draft.record.edit < old.record.edit || draft.record.position < old.record.position || draft.record.errors < old.record.errors ||
            (draft.record.edit === old.record.edit && draft.elapsedMs <= old.elapsedMs)) return {item:summary(previous)};
      } else if (items.length >= 16) throw new GameError('已经保存了 16 局待接单练，请先移除一份已接收的副本。',409);
      const next = {draft, sender:owner, sentAt:now(), version:digest(JSON.stringify(draft))};
      await atomicJson(file, [...items.filter((item) => item !== previous), next]);
      return {item:summary(next)};
    }
    const selected = items.find((item) => item.draft.id === input.id);
    if (!selected) throw new GameError('这份待接单练已移除，请刷新列表。',410);
    if (op === 'receive') return {draft:selected.draft, version:selected.version};
    if (input.version !== selected.version) throw new GameError('进度已更新，请刷新后再移除。',409);
    await atomicJson(file, items.filter((item) => item !== selected));
    return {removed:true};
  }
  // Record numbers reflect arrival order, including an offline device's older results.
  async function indexFor(id) {
    if (indexes.has(id)) {
      const index = indexes.get(id);
      indexes.delete(id); indexes.set(id, index);
      return index;
    }
    const files = (await readdir(join(base, id))).sort();
    const entries = [];
    for (const file of files) {
      const match = /^(\d{12})--([\w-]{1,180})(\.t[a-f0-9]{16})?\.json$/.exec(file);
      if (match) indexEntry(entries,Number(match[1]),match[2],file,match[3]);
    }
    const index = { entries, ids:new Map(entries.map((item) => [item.id,item])), legacyReaders:new Set() };
    if (indexes.size >= 64) indexes.delete(indexes.keys().next().value);
    indexes.set(id, index);
    return index;
  }
  async function records(op, id, input, owner) {
    const index = await indexFor(id);
    if (op === 'missing') {
      if (!Array.isArray(input.ids) || input.ids.length > 200 || !input.ids.every((v) => typeof v === 'string' && idPattern.test(v))) {
        throw new GameError('战绩编号格式有误。', 400);
      }
      const missing = new Set(input.ids.filter((key) => !index.ids.has(key)));
      if (input.timed !== undefined) {
        if (!Array.isArray(input.timed) || input.timed.length > input.ids.length || !input.timed.every((key) => input.ids.includes(key))) {
          throw new GameError('接棒计时编号格式有误。',400);
        }
        await Promise.all([...new Set(input.timed)].map(async (key) => {
          const item = index.ids.get(key);
          if (!item) return;
          item.timed ??= Boolean(JSON.parse(await readFile(join(base,id,item.file),'utf8')).relayPartial);
          if (!item.timed) missing.add(key);
        }));
      }
      return { missing:[...missing], ...checkpoint(index.entries.at(-1)) };
    }
    if (op === 'push') {
      if (!Array.isArray(input.rows) || input.rows.length > 24) throw new GameError('同步批次太大。', 400);
      let rows;
      try { rows = input.rows.map(validateEntry); } catch (error) { throw new GameError(error.message, 400); }
      let added = 0;
      for (const candidate of rows) {
        let row = candidate, revision = '';
        const previous = index.ids.get(row.id);
        if (previous) {
          if (!row.relayPartial || previous.timed) continue;
          const stored = JSON.parse(await readFile(join(base,id,previous.file),'utf8'));
          previous.timed = Boolean(stored.relayPartial);
          row = recoverRelayTime(stored,candidate);
          if (!row) continue;
          revision = '.t' + digest(JSON.stringify([row.ms,row.relayPartial.count,row.relayPartial.ms])).slice(0,16);
        }
        const seq = (index.entries.at(-1)?.seq ?? 0) + 1;
        const file = String(seq).padStart(12, '0') + '--' + row.id + revision + '.json';
        await atomicJson(join(base, id, file), row);
        indexEntry(index.entries, seq, row.id, file, revision);
        const item = index.entries.at(-1);
        item.timed = Boolean(row.relayPartial);
        index.ids.set(row.id,item); added++;
      }
      return { added };
    }
    const cursor = input.after ?? 0;
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new GameError('同步位置无效。', 400);
    const reset = () => ({reset:true, rows:[], ...checkpoint(), more:false});
    if (cursor > (index.entries.at(-1)?.seq ?? 0)) return reset();
    if (!Object.hasOwn(input, 'proof')) {
      // Older clients already understand a reset. Recheck once when their snapshot is unknown.
      if (cursor && !index.legacyReaders.has(owner)) return reset();
      if (!cursor) index.legacyReaders.add(owner);
    }
    let start = 0, end = index.entries.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (index.entries[middle].seq <= cursor) start = middle + 1;
      else end = middle;
    }
    const previous = checkpoint(index.entries[start-1]);
    // Legacy clients send only a number. New clients verify every ID up to that position.
    if (cursor && Object.hasOwn(input, 'proof') && (previous.cursor !== cursor || previous.proof !== input.proof)) return reset();
    const slice = index.entries.slice(start, start + 32);
    const rows = await Promise.all(slice.map(async (item) => JSON.parse(await readFile(join(base, id, item.file), 'utf8'))));
    return { rows, ...(slice.length ? checkpoint(slice.at(-1)) : previous), more:start + slice.length < index.entries.length, relayTiming:1 };
  }
  return async function operate(op, authorization, input) {
    if (op === 'start') {
      const id = randomBytes(16).toString('hex');
      await mkdir(join(base,id), { recursive:true, mode:0o700 });
      return enroll(id, []);
    }
    if (op === 'join') return joinDevice(input);
    const match = /^Bearer ([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/.exec(authorization ?? '');
    if (!match) throw authError();
    const [,id,secret] = match, owner = digest(secret);
    return locked(id, async () => {
      const list = await devices(id);
      if (!list.includes(owner)) throw authError();
      if (op === 'code') return issue(id, owner);
      if (op === 'leave') {
        const remaining = list.filter((hash) => hash !== owner);
        if (remaining.length) await atomicJson(join(base,id,'devices.json'), remaining);
        else {
          // Atomically detach the profile before reclaiming its last remote copy.
          const removed = join(base,'.removed-' + randomUUID());
          await rename(join(base,id), removed);
          indexes.delete(id);
          await rm(removed, { recursive:true, force:true });
        }
        invalidate(owner);
        return { left:true };
      }
      if (['handoffs','send','receive','withdraw'].includes(op)) return handoffs(op,id,input,owner);
      if (!['missing','push','pull'].includes(op)) throw new GameError('未知同步操作。', 404);
      return records(op,id,input,owner);
    });
  };
}

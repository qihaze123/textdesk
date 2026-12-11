import { validDraft, newestFirst, personalRecord, portableDraft, recoverRelayTime } from './history.js';
import { practiceWrite, restorePractice } from './practice-save.js';

// Some private/embedded browsers deny storage. Keep the current session usable and
// distinguish an unsaved checkpoint from one acknowledged by persistent storage.
function browserStore(name, changed) {
  const unsaved = new Map();
  return {
    readable() {
      try { return window[name].length >= 0; } catch { return false; }
    },
    getItem(key) {
      if (unsaved.has(key)) return unsaved.get(key);
      try { return window[name].getItem(key); } catch { return null; }
    },
    setItem(key, value, required = false) {
      try { window[name].setItem(key, value); unsaved.delete(key); }
      catch (error) { unsaved.set(key, value); if (required) throw error; }
      changed?.(key);
    },
    removeItem(key) {
      try { window[name].removeItem(key); unsaved.delete(key); }
      catch { unsaved.set(key, null); }
      changed?.(key);
    },
    keys() {
      let keys = [];
      try { keys = Object.keys(window[name]); } catch { /* Only this session is readable. */ }
      return [...new Set([...keys, ...unsaved.keys()])].filter((key) => unsaved.get(key) !== null);
    }
  };
}
export const deviceStore = browserStore('localStorage', draftChanged);
export const tabStore = browserStore('sessionStorage');
export const practiceKey = 'textdesk-practice-prompts';

let connection;
const activeKey = 'textdesk:draft:';
const pendingKey = 'textdesk:pending:';
const writingKey = 'textdesk:writing:';
const editorKey = 'textdesk:current-editor';
const headKey = 'practice-draft:';
const historyChange = 'textdesk:history-change';
const relayTimeKey = 'relay-time:';
const writers = new Map();
const localStages = new Map();
const finished = new Set();
const unpack = (raw) => { try { return JSON.parse(raw); } catch { return null; } };
const keysFor = (prefix) => deviceStore.keys().filter((key) => key.startsWith(prefix));
const request = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

function database() {
  if (!connection) {
    const open = indexedDB.open('textdesk-history', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('records', { keyPath: 'id' });
      open.result.createObjectStore('cursors');
    };
    connection = request(open).then((db) => {
      db.onversionchange = () => { db.close(); connection = null; };
      return db;
    }).catch((error) => { connection = null; throw error; });
  }
  return connection;
}

async function transaction(name, mode, operation) {
  const db = await database();
  const tx = db.transaction(name, mode);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error('本地战绩写入中断。'));
  });
  const stores = [name].flat().map((store) => tx.objectStore(store));
  const [value] = await Promise.all([operation(...stores), done]);
  return value;
}

function notifyHistory() {
  deviceStore.setItem(historyChange, Date.now() + '-' + Math.random());
  window.dispatchEvent(new Event('textdesk-history-changed'));
}
function notifyAdded() {
  notifyHistory();
  journal.onAdd?.();
}

export const journal = {
  remember(row) {
    const key = pendingKey + row.id;
    deviceStore.setItem(key, JSON.stringify(row));
    return settle(key, row);
  },
  async add(rows, imported = false) {
    const restore = imported && rows.some((r) => r.mode === 'solo') && (await import('./prompts.js')).rememberPracticeRecords;
    const count = await transaction(['records','cursors'], 'readwrite', async (store, cursors) => {
      let added = 0;
      const practiceRows = [];
      // Queue each distinct key once. The write transaction serializes imports from other tabs.
      const unique = new Map(rows.map((row) => [row.id, row]));
      for (const row of rows) if (row.relayPartial) {
        const restored = recoverRelayTime(unique.get(row.id),row);
        if (restored) unique.set(row.id,restored);
      }
      await Promise.all([...unique.values()].map(async (row) => {
        if (row.relayPartial) {
          const previous = await request(store.get(row.id));
          const next = previous ? recoverRelayTime(previous,row) : row;
          if (next) {
            await Promise.all([request(store.put(next)),request(cursors.put(true,relayTimeKey + row.id))]);
            added++;
          }
        } else {
          const solo = restore && row.mode === 'solo';
          const previous = await request(solo ? store.get(row.id) : store.getKey(row.id));
          if (previous === undefined) { await request(store.add(row)); added++; }
          if (solo) practiceRows.push(previous ?? row);
          if (validSoloId(row.id)) await request(cursors.delete(headKey + row.id));
        }
      }));
      if (practiceRows.length) {
        const old = await request(cursors.get('practice-rotation')) ?? unpack(deviceStore.getItem(practiceKey));
        const next = restore(old, practiceRows);
        if (next !== old) await request(cursors.put(next, 'practice-rotation'));
      }
      return added;
    });
    for (const row of rows) if (validSoloId(row.id)) deviceStore.removeItem(activeKey + row.id);
    if (count) notifyAdded();
    return count;
  },
  async restoreDraft(value) {
    const draft = portableDraft(value);
    const remember = !draft.prompt.reviewChars && (await import('./prompts.js')).rememberPracticeRecords;
    const result = await transaction(['records', 'cursors'], 'readwrite', async (records, cursors) => {
      const key = 'resume-map:' + draft.id;
      const cursor = await request(cursors.get(key));
      const head = (id) => practiceHead(records, cursors, id);
      const [original, target] = await Promise.all([head(draft.id), cursor && head(cursor.id)]);
      const next = restorePractice(draft, original, cursor, target);
      if (next.cursor) await request(cursors.put(next.cursor, key));
      if (next.draft) await request(cursors.put(next.draft, headKey + next.id));
      if (remember) {
        const before = await request(cursors.get('practice-rotation')) ?? unpack(deviceStore.getItem(practiceKey));
        const after = remember(before, [{mode:'solo', title:draft.prompt.title, difficulty:draft.difficulty, endedAt:draft.updatedAt}]);
        if (before !== after) await request(cursors.put(after, 'practice-rotation'));
      }
      return {id:next.id, status:next.status};
    });
    // Read the committed head: another tab may already have continued or finished it.
    await transaction(['records','cursors'], 'readonly', async (records, cursors) => {
      const head = await practiceHead(records, cursors, result.id);
      if (head?.status) deviceStore.removeItem(activeKey + result.id);
      else if (head) deviceStore.setItem(activeKey + result.id, JSON.stringify(head));
    });
    if (result.status !== 'existing') notifyHistory();
    return result;
  },
  ids() { return transaction('records','readonly',(s) => request(s.getAllKeys())); },
  async syncInventory(includeTiming) {
    if (!includeTiming) return {ids:await this.ids(), timed:[]};
    const [ids, markers] = await transaction(['records','cursors'],'readonly',(records,cursors) => Promise.all([
      request(records.getAllKeys()),request(cursors.getAllKeys(IDBKeyRange.bound(relayTimeKey,relayTimeKey + '\uffff')))
    ]));
    return {ids,timed:markers.map((key) => key.slice(relayTimeKey.length))};
  },
  rows(ids) { return transaction('records', 'readonly', (s) => Promise.all(ids.map((id) => request(s.get(id))))).then((rows) => rows.filter(Boolean)); },
  async list() { return newestFirst(await transaction('records', 'readonly', (s) => request(s.getAll()))); },
  syncPoint(id) { return transaction('cursors', 'readonly', (s) => request(s.get('device-sync:' + id))); },
  saveSyncPoint(id, point) { return transaction('cursors', 'readwrite', (s) => request(s.put(point, 'device-sync:' + id))); },
  receivedHandoffs(group, versions) {
    return transaction(['records','cursors'], 'readonly', (records, cursors) => Promise.all(versions.map(async (version) => {
      const id = await request(cursors.get('received:' + group + ':' + version));
      if (!validSoloId(id)) return null;
      const [row, draft] = await Promise.all([request(records.getKey(id)),request(cursors.getKey(headKey + id))]);
      return row || draft || localHead(id) ? id : null;
    })));
  },
  markHandoff(group, version, id) {
    return transaction('cursors','readwrite',(store) => request(store.put(id,'received:' + group + ':' + version)));
  },
  async cursor(key) { return await transaction('cursors', 'readonly', (s) => request(s.get(key))) ?? 0; },
  setCursor(key, number, replace = false) { return transaction('cursors', 'readwrite', async (s) => {
    const old = await request(s.get(key)) ?? 0;
    if (replace || number > old) await request(s.put(number, key));
  }); }
};

const draftListeners = new Set();
function draftChanged(key) {
  if (!draftListeners.size || !(key === null || key.startsWith(activeKey) || key.startsWith(pendingKey))) return;
  const id = key === null ? null : key.slice(key.startsWith(activeKey) ? activeKey.length : pendingKey.length);
  for (const listener of draftListeners) listener(id);
}

export function watchDrafts(render, signal) {
  const current = new Map(), changed = new Set();
  let timer, reload = true;
  function refresh() {
    clearTimeout(timer);
    timer = undefined;
    if (reload) {
      current.clear();
      for (const draft of drafts()) current.set(draft.id, draft);
      reload = false;
    } else {
      for (const id of changed) {
        const draft = savedDraft(id);
        if (draft) current.set(id, draft);
        else current.delete(id);
      }
    }
    changed.clear();
    render(current);
  }
  // A burst of checkpoints from another tab needs only one view update.
  const schedule = (id) => {
    if (id === null) reload = true;
    else changed.add(id);
    timer ??= setTimeout(refresh, 120);
  };
  draftListeners.add(schedule);
  window.addEventListener('pageshow', (event) => { if (event.persisted) schedule(null); }, {signal});
  signal.addEventListener('abort', () => { clearTimeout(timer); draftListeners.delete(schedule); }, {once:true});
  refresh();
  return refresh;
}

export function savedDraft(id) {
  if (finished.has(id) || deviceStore.getItem(pendingKey + id)) return null;
  const draft = unpack(deviceStore.getItem(activeKey + id));
  return draft?.id === id && validDraft(draft) ? draft : null;
}

export function drafts() {
  return keysFor(activeKey).map((key) => savedDraft(key.slice(activeKey.length))).filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

async function settle(key, row) {
  await journal.add([row]);
  deviceStore.removeItem(activeKey + row.id);
  deviceStore.removeItem(key);
}

const localHead = (id) => unpack(deviceStore.getItem(pendingKey + id)) ?? unpack(deviceStore.getItem(activeKey + id));
const validSoloId = (id) => /^solo-[a-f0-9]{32}$/.test(id);
async function practiceHead(records, cursors, id) {
  const [row, draft] = await Promise.all([request(records.get(id)), request(cursors.get(headKey + id))]);
  return row ?? draft ?? localHead(id);
}

function validChange(change) {
  return /^solo-[a-f0-9]{32}$/.test(change?.origin) && /^solo-[a-f0-9]{32}$/.test(change?.editor) &&
    Number.isSafeInteger(change.serial) && change.serial > 0 &&
    (change.value?.round?.result || validDraft(change.value));
}

function staged(editor) {
  const local = localStages.get(editor);
  if (local) return deviceStore.getItem(local) ? [local] : [];
  const prefix = writingKey + editor + ':';
  return keysFor(prefix).sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)));
}

async function flushWriter(editor, expected) {
  const seed = expected ?? unpack(deviceStore.getItem(staged(editor)[0]));
  if (!validChange(seed) || editor !== seed.editor) return {};
  const result = await transaction(['records', 'cursors'], 'readwrite', async (records, cursors) => {
    const head = (id) => practiceHead(records, cursors, id);
    const [original, alternate] = await Promise.all([head(seed.origin), head(seed.editor)]);
    // Another tab may have recovered this writer while we waited for its transaction.
    const keys = staged(editor);
    const change = unpack(deviceStore.getItem(keys[0]));
    if (!validChange(change) || change.editor !== seed.editor || change.origin !== seed.origin) {
      return {id:alternate ? seed.editor : seed.origin};
    }
    const chosen = practiceWrite(change, original, alternate);
    const cursor = headKey + chosen.id;
    if (chosen.row) await Promise.all([request(records.add(chosen.row)), request(cursors.delete(cursor))]);
    if (chosen.draft) {
      await request(cursors.put(chosen.draft, cursor));
      deviceStore.setItem(activeKey + chosen.id, JSON.stringify(chosen.draft));
    }
    const selectedHead = chosen.id === editor ? alternate : original;
    return {...chosen, complete:Boolean(chosen.row || selectedHead?.status), keys};
  });
  if (result.complete) {
    finished.add(result.id);
    deviceStore.removeItem(activeKey + result.id);
  }
  if (result.row) notifyAdded();
  // Each write has its own key. Recovery in another tab can retire exactly the
  // committed versions even when the owner types again during the commit.
  for (const key of result.keys ?? []) deviceStore.removeItem(key);
  return result;
}

function drainWriter(editor, expected) {
  if (!writers.has(editor)) {
    const run = async () => {
      let result;
      do { result = await flushWriter(editor, expected); }
      while (result.keys && staged(editor).length);
      return result.id;
    };
    writers.set(editor, run().finally(() => writers.delete(editor)));
  }
  return writers.get(editor);
}

export async function recoverPracticeWrites() {
  const editors = keysFor(writingKey).map((key) => key.slice(writingKey.length).split(':')[0]);
  for (const editor of new Set(editors)) await drainWriter(editor);
}

export async function savedRunId(id) {
  await recoverPracticeWrites();
  const current = unpack(tabStore.getItem(editorKey));
  const ids = current?.origin === id ? [current.editor, id] : [id];
  const heads = await transaction(['records', 'cursors'], 'readonly', async (records, cursors) =>
    Promise.all(ids.map(async (key) => {
      const [row, draft] = await Promise.all([request(records.getKey(key)), request(cursors.get(headKey + key))]);
      if (row) { finished.add(key); deviceStore.removeItem(activeKey + key); }
      else if (draft) deviceStore.setItem(activeKey + key, JSON.stringify(draft));
      return row || draft || localHead(key);
    })));
  if (heads[0]) return ids[0];
  return id;
}

export function acknowledgeRun(id, complete) {
  const current = unpack(tabStore.getItem(editorKey));
  if (current && (id === current.editor || complete && id === current.origin)) tabStore.removeItem(editorKey);
}

export async function rotatePractice(draw) {
  let drawn = false;
  try {
    const { rememberPracticeRecords } = await import('./prompts.js');
    await transaction(['cursors','records'], 'readwrite', async (store, records) => {
      // Wait until this tab holds the write transaction before updating the shared topic list.
      let used = await request(store.get('practice-rotation')) ?? unpack(deviceStore.getItem(practiceKey));
      if (used == null) {
        // Older imports could already have receipts but no local drawing history.
        const prior = await request(records.getAll(IDBKeyRange.bound('solo-', 'solo-\uffff')));
        used = rememberPracticeRecords(used, prior);
      }
      drawn = true;
      await request(store.put(draw(used), 'practice-rotation'));
    });
  } catch (error) {
    if (drawn) throw error;
    draw();
  }
}

export async function savePractice(change) {
  const oldKey = localStages.get(change.editor);
  const previous = oldKey && unpack(deviceStore.getItem(oldKey));
  if (change.passive && previous && !previous.passive) change = {...change, passive:false};
  // Stage synchronously so even a reload between keystroke and transaction is recoverable.
  const key = writingKey + change.editor + ':' + change.serial;
  deviceStore.setItem(key, JSON.stringify(change));
  localStages.set(change.editor, key);
  if (oldKey) deviceStore.removeItem(oldKey);
  tabStore.setItem(editorKey, JSON.stringify({origin:change.origin, editor:change.editor}));
  let id;
  try { id = await drainWriter(change.editor, change); }
  catch (error) {
    // If IndexedDB is unavailable, separate resumed editors on their first
    // new input. Keep each writer's pending value for a later database retry.
    const original = localHead(change.origin) ?? (change.parent ? {status:'unavailable'} : null);
    const fallback = practiceWrite(change, change.parent && !change.passive ? {status:'unavailable'} : original, localHead(change.editor));
    if (fallback.row) {
      deviceStore.setItem(pendingKey + fallback.id, JSON.stringify(fallback.row));
      deviceStore.removeItem(activeKey + fallback.id);
      finished.add(fallback.id);
    }
    if (fallback.draft) deviceStore.setItem(activeKey + fallback.id, JSON.stringify(fallback.draft));
    id = fallback.id;
    window.dispatchEvent(new Event('textdesk-storage-error'));
  }
  if (change.value.round) {
    localStages.delete(change.editor);
    tabStore.setItem('textdesk-practice-result', JSON.stringify({...change.value, round:{...change.value.round, id}}));
  }
  return id;
}

export async function recoverHistory() {
  for (const key of keysFor(pendingKey)) {
    const row = unpack(deviceStore.getItem(key));
    if (row?.id) { finished.add(row.id); await settle(key, row); }
  }
  await recoverPracticeWrites();
  const stored = await transaction('cursors', 'readonly', (store) =>
    request(store.getAll(IDBKeyRange.bound(headKey, headKey + '\uffff'))));
  for (const draft of stored) {
    if (validDraft(draft) && !finished.has(draft.id)) deviceStore.setItem(activeKey + draft.id, JSON.stringify(draft));
  }
  const legacy = unpack(tabStore.getItem('textdesk-practice-result'));
  if (legacy?.practice && legacy.round?.result) await journal.add([personalRecord(legacy)]);
}

window.addEventListener('storage', (event) => {
  if (event.storageArea === window.localStorage) draftChanged(event.key);
  if (event.key?.startsWith(pendingKey) && event.newValue) finished.add(event.key.slice(pendingKey.length));
  if (event.key === historyChange) window.dispatchEvent(new Event('textdesk-history-changed'));
});

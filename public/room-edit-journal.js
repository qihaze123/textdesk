import { chars, judgeCommit, maxCommitLength } from './rules.js';

export const editLifetime = 20 * 60_000;
export const editFileKey = /^[a-f0-9]{16}-[1-9]\d{0,15}$/;
const browserPrefix = 'textdesk:room-edit:';
export function browserEditStore(device) {
  return {
    keys: () => device.keys().filter((key) => key.startsWith(browserPrefix)).map((key) => key.slice(browserPrefix.length)),
    read: (key) => device.getItem(browserPrefix + key),
    write: (key, value) => device.setItem(browserPrefix + key, value, true),
    remove: (key) => device.removeItem(browserPrefix + key)
  };
}

// Each formal input has an immutable key. An acknowledgment in another window
// can remove that exact input without replacing a newer writer's queue.
export function roomEditJournal(store, origin, warn) {
  const writer = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => n.toString(16).padStart(2,'0')).join('');
  let identity, roundId, number, activeTurn, target, selection, skipEnglish, warned = false;
  function unavailable() {
    if (!warned) warn?.('这台设备暂时不能保存待同步输入，请保持当前窗口打开。');
    warned = true;
  }
  function remove(key) {
    if (key) try { store.remove(key); } catch { unavailable(); }
  }
  function restore(state, turn, writable) {
    identity = JSON.stringify([origin,state.code,state.self]);
    roundId = state.round?.id;
    number = state.number;
    activeTurn = turn;
    target = writable && (turn === null ? state.round.prompt.text : state.round.prompt.lines[turn]);
    skipEnglish = state.round?.prompt?.skipEnglish === true;
    const next = JSON.stringify([identity,roundId,turn,writable]);
    if (selection === next) return [];
    selection = next;
    const candidates = [], now = Date.now();
    try {
      for (const key of store.keys()) {
        if (!editFileKey.test(key)) continue;
        let row;
        try { row = JSON.parse(store.read(key)); } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
        if (!row || !Number.isSafeInteger(row.expires) || row.expires <= now) { remove(key); continue; }
        if (row.identity !== identity) continue;
        if (row.number < number || row.round === roundId && (state.phase === 'results' || row.turn < turn)) { remove(key); continue; }
        if (row.round !== roundId || row.turn !== turn) continue;
        if (!writable) {
          const record = turn === null ? state.round?.records?.[state.self] : state.round?.turns?.[turn];
          if (record?.doneAt != null) remove(key);
          continue;
        }
        const edit = row.payload;
        if (!edit || !Number.isSafeInteger(edit.edit) || key !== edit.writer + '-' + edit.edit ||
            !Number.isSafeInteger(edit.parent) || edit.parent < state.typing.edit || edit.edit <= edit.parent ||
            !Number.isSafeInteger(edit.base) || edit.base < 0 || typeof edit.text !== 'string' || !edit.text ||
            edit.text.length > 2 * maxCommitLength || chars(edit.text).length > maxCommitLength || /[\p{Cc}\p{Cf}]/u.test(edit.text)) {
          remove(key); continue;
        }
        candidates.push({key,payload:edit});
      }
    } catch { unavailable(); }
    const pending = [];
    let parent = state.typing?.edit, parentWriter = state.typing?.writer, position = state.typing?.position;
    // Follow one chain from the confirmed edit. Equal positions can also be
    // separate mistakes, so the position on its own cannot identify a parent.
    candidates.sort((a,b) => a.payload.edit - b.payload.edit || a.key.localeCompare(b.key));
    for (const {key,payload} of candidates) {
      if (payload.parent !== parent || payload.base !== position || (parentWriter && payload.parentWriter && parentWriter !== payload.parentWriter)) continue;
      const result = judgeCommit(target, position, payload.text, undefined, skipEnglish);
      parent = payload.edit;
      parentWriter = payload.writer;
      position = result.position;
      pending.push({key,payload,after:{edit:parent,writer:parentWriter,position,mistake:result.mistake}});
    }
    return pending;
  }
  function save(payload, errors) {
    const key = writer + '-' + payload.edit;
    try {
      // The service stops at the first error. The rest of the IME commit
      // and any composition that is still in progress never go into storage.
      const text = errors ? chars(payload.text).slice(0,
        judgeCommit(target, payload.base, payload.text, undefined, skipEnglish).accepted + 1).join('') : payload.text;
      store.write(key, JSON.stringify({identity,round:roundId,number,turn:activeTurn,
        expires:Date.now()+editLifetime,payload:{...payload,text}}));
      return key;
    } catch { unavailable(); }
  }
  return {writer,restore,save,remove};
}

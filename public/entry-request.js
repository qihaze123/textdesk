export function newEntry(origin, code, data) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return {key, origin, code, data, at:Date.now()};
}

export function pendingEntries(entries) {
  return entries.filter((e) => {
    if (!e || typeof e.key !== 'string' || !/^[a-f0-9]{64}$/.test(e.key) || !Number.isSafeInteger(e.at) || typeof e.data?.nickname !== 'string') return false;
    if (e.code !== null && (typeof e.code !== 'string' || !/^[a-z0-9]{10}$/.test(e.code))) return false;
    try { const url = new URL(e.origin); return /^https?:$/.test(url.protocol) && url.origin === e.origin; }
    catch { return false; }
  }).sort((a,b) => b.at - a.at);
}

export const entryPath = (code) => code ? '/api/rooms/' + code + '/join' : '/api/rooms';
export function confirmedEntry(result, code) {
  if (typeof result?.code !== 'string' || !/^[a-z0-9]{10}$/.test(result.code) || (code && code !== result.code) ||
      typeof result.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(result.token)) {
    throw new Error('服务未返回完整的房间身份。');
  }
  return result;
}
export function entryLabel({code, data}, recover = false) {
  const verb = code ? (data.watch ? '观战' : '入座') : '开房';
  const label = recover ? {观战:'恢复观战', 入座:'找回座位', 开房:'找回房间'}[verb] : verb;
  return [label, code || data.name || '文本录入协作', data.nickname].filter(Boolean).join(' · ');
}
export const entryRejected = (status) => [400, 403, 409, 410, 413, 415].includes(status);

export const entryPrefix = 'textdesk:entry-request:';
export function browserEntryRequests(tab, device, origin) {
  function storeEntry(store, field, record) {
    try { store.setItem(field, JSON.stringify(record), true); return true; } catch { return false; }
  }
  function save({key, code, data, at}) {
    const field = entryPrefix + key, entry = {key, code, data, at, origin};
    const deviceSaved = storeEntry(device, field, entry);
    const tabSaved = storeEntry(tab, field, {...entry, shared:deviceSaved});
    return {deviceSaved, tabSaved};
  }
  function records(store) {
    const result = [];
    for (const field of store.keys()) {
      if (!field.startsWith(entryPrefix)) continue;
      try {
        const entry = JSON.parse(store.getItem(field));
        if (entry?.origin === origin && entryPrefix + entry.key === field) result.push(entry);
      } catch { /* Keep the other recovery records available. */ }
    }
    return pendingEntries(result);
  }
  function list() {
    const entries = new Map(records(device).map((e) => [e.key, {...e, ownTab:false}]));
    for (const e of records(tab)) {
      if (e.shared && !entries.has(e.key) && device.readable()) {
        // Another window completed or dismissed this request while this tab was asleep.
        tab.removeItem(entryPrefix + e.key);
        continue;
      }
      if (e.shared === undefined) save(e); // Migrate requests from session-only versions.
      entries.set(e.key, {...e, ownTab:true});
    }
    return [...entries.values()].sort((a,b) => b.at - a.at);
  }
  function remove(key) {
    const field = entryPrefix + key;
    device.removeItem(field); tab.removeItem(field);
  }
  return {save, list, remove, has:(key) => Boolean(tab.getItem(entryPrefix + key) || device.getItem(entryPrefix + key)),
    confirmed(key, tabSaved, deviceSaved) {
      // If only this tab could save the membership, keep the device's recovery copy.
      let tabOnly = false;
      try { tabOnly = JSON.parse(tab.getItem(entryPrefix + key))?.shared === false; } catch {}
      if (deviceSaved || tabSaved && (tabOnly || !device.getItem(entryPrefix + key))) remove(key);
    }
  };
}

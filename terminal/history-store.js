import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, unwatchFile, watch, watchFile, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { validDraft, newestFirst, personalRecord, portableDraft, recoverRelayTime, validateEntry } from '../public/history.js';
import { practiceWrite, restorePractice } from '../public/practice-save.js';
import { withFileLock } from './file-lock.js';

function read(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export function fileHistory(root, profile) {
  const dir = join(root, profile + '.history');
  const damaged = new Set();
  function readable(file, kind) {
    try {
      const data = read(file);
      if (data === null) { damaged.delete(file); return null; }
      if (kind === 'entry') validateEntry(data);
      if (kind === 'draft' && !validDraft(data)) throw new Error('单练存档格式有误。');
      if (kind === 'cursor' && !(Number.isSafeInteger(data) && data >= 0)) throw new Error('历史游标无效。');
      if (kind === 'received' && (typeof data !== 'string' || !/^solo-[a-f0-9]{32}$/.test(data))) throw new Error('接收标记格式有误。');
      damaged.delete(file);
      return data;
    } catch (error) {
      if (error.code) throw error;
      damaged.add(file);
      return null;
    }
  }
  const path = (kind, id) => {
    if (!/^[\w-]{1,180}$/.test(id)) throw new Error('无效的记录编号。');
    return join(dir, kind + '-' + id + '.json');
  };
  function write(file, data, immutable = false) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, '.new-' + randomUUID());
    writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    try {
      if (immutable) linkSync(temp, file);
      else { renameSync(temp, file); return true; }
      return true;
    } catch (error) { if (immutable && error.code === 'EEXIST') return false; throw error; }
    finally { if (existsSync(temp)) unlinkSync(temp); }
  }
  function list(kind) {
    let files;
    try { files = readdirSync(dir); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return files.filter((name) => name.startsWith(kind + '-') && name.endsWith('.json')).map((name) => readable(join(dir, name), kind)).filter(Boolean);
  }
  function saveRow(row, repair) {
    const dest = path('entry', row.id);
    function save(value, immutable = false) {
      // Publish the hint first. A sync always reads the actual receipt before sending it.
      if (value.relayPartial) {
        const marker = path('relay-time',row.id);
        if (!existsSync(marker)) write(marker,true,true);
      }
      return write(dest,value,immutable);
    }
    if (!existsSync(dest) && save(row,true)) return true;
    if (!repair && !row.relayPartial) return false;
    const previous = readable(dest,'entry');
    if (previous) {
      const restored = recoverRelayTime(previous,row);
      return restored ? save(restored) : false;
    }
    if (!repair) return false;
    // Keep the damaged bytes before restoring this one receipt from the user's backup.
    linkSync(dest, join(dir, '.damaged-' + randomUUID()));
    save(row);
    damaged.delete(dest);
    return true;
  }
  function add(rows, repair = false) {
    let added = 0;
    const practiceRows = [];
    for (const row of rows) {
      const changed = row.relayPartial ? withFileLock(dir,'timing-' + row.id,() => saveRow(row,repair)) : saveRow(row,repair);
      if (changed) added++;
      if (repair && journal.onImportPractice && row.mode === 'solo') {
        const canonical = changed ? row : readable(path('entry', row.id), 'entry');
        if (canonical?.mode === 'solo') practiceRows.push(canonical);
      }
    }
    // A retry can find all receipts already written if a previous rotation write failed.
    if (practiceRows.length) journal.onImportPractice(practiceRows);
    if (added) journal.onAdd?.();
    return added;
  }
  function syncInventory(includeTiming = false) {
    const ids = [], timed = [];
    let files;
    try { files = readdirSync(dir); } catch (error) { if (error.code === 'ENOENT') return {ids,timed}; throw error; }
    for (const file of files) {
      const match = /^(entry|relay-time)-([\w-]{1,180})\.json$/.exec(file);
      if (match?.[1] === 'entry') ids.push(match[2]);
      else if (includeTiming && match) timed.push(match[2]);
    }
    return {ids,timed};
  }
  const head = (id) => readable(path('entry', id), 'entry') ?? readable(path('draft', id), 'draft');
  const journal = {
    practiceHead:head,
    add, syncInventory,
    ids: () => syncInventory().ids,
    rows: (ids) => ids.map((id) => readable(path('entry', id), 'entry')).filter(Boolean),
    get warning() { return damaged.size ? '有 ' + damaged.size + ' 个本机存档无法读取，其余记录可用。' : ''; },
    list: () => newestFirst(list('entry')),
    // A menu can reuse its snapshot until a writer publishes a receipt or a backup repair by link/rename.
    viewStamp() {
      const s = statSync(dir, {bigint:true, throwIfNoEntry:false});
      return s ? [s.ino, s.ctimeNs, s.mtimeNs].join('/') : '';
    },
    cursor: (key) => readable(path('cursor', key), 'cursor') ?? 0,
    setCursor: (key, n) => write(path('cursor', key), n),
    syncPoint: (id) => readable(path('sync', id), 'sync'),
    saveSyncPoint: (id, point) => write(path('sync', id), point),
    receivedHandoffs(group, versions) {
      return versions.map((version) => {
        const id = readable(path('received',group + '-' + version),'received');
        return id && head(id) ? id : null;
      });
    },
    markHandoff(group, version, id) { write(path('received',group + '-' + version), id); },
    drafts: () => list('draft').filter((d) => !existsSync(path('entry', d.id))).sort((a, b) => b.updatedAt - a.updatedAt),
    observePractice(changed) {
      let watcher, timer, reload = true, receipts = false, polling = false;
      const dirty = new Set(), current = new Map();
      function load() {
        if (reload) {
          current.clear();
          for (const d of journal.drafts()) current.set(d.id, d);
        } else {
          for (const id of dirty) {
            const d = head(id);
            if (d && !d.status) current.set(id, d);
            else current.delete(id);
          }
        }
        reload = false;
        dirty.clear();
      }
      function schedule() {
        timer ??= setTimeout(() => {
          timer = undefined;
          const before = current.size, scores = receipts || reload;
          receipts = false;
          load();
          changed({countChanged:before !== current.size, scores});
        }, 120);
      }
      function fallback() {
        watcher?.close();
        watcher = null;
        if (!polling) {
          polling = true;
          watchFile(dir, {interval:500, persistent:false}, retry);
        }
      }
      function attach() {
        try {
          watcher = watch(dir, {persistent:false}, (event, name) => {
            if (!name || name === basename(dir)) {
              reload = true;
              if (!existsSync(dir)) fallback();
            } else {
              const match = /^(draft|entry)-([\w-]+)\.json$/.exec(name);
              if (!match) return;
              if (match[1] === 'entry') receipts = true;
              if (match[2].startsWith('solo-')) dirty.add(match[2]);
            }
            schedule();
          });
          watcher.on('error', () => { fallback(); reload = true; schedule(); });
          if (polling) { unwatchFile(dir, retry); polling = false; }
        } catch { fallback(); }
      }
      function retry() { attach(); reload = true; schedule(); }
      attach();
      load();
      return {
        list:() => [...current.values()].sort((a, b) => b.updatedAt - a.updatedAt),
        close() {
          watcher?.close();
          if (polling) unwatchFile(dir, retry);
          clearTimeout(timer);
        }
      };
    },
    restoreDraft(value) {
      const draft = portableDraft(value);
      const result = withFileLock(dir, 'practice', () => {
        const mapping = path('resume-map', draft.id);
        const cursor = read(mapping);
        const next = restorePractice(draft, head(draft.id), cursor, cursor && head(cursor.id));
        if (next.cursor) write(mapping, next.cursor);
        if (next.draft) write(path('draft', next.id), next.draft);
        return next;
      });
      if (!draft.prompt.reviewChars) journal.onImportPractice?.([{mode:'solo', title:draft.prompt.title, difficulty:draft.difficulty, endedAt:draft.updatedAt}]);
      return {id:result.id, status:result.status};
    },
    savePractice(change) {
      const {origin, editor} = change;
      return withFileLock(dir, 'practice', () => {
        const select = () => practiceWrite(change, head(origin), head(editor));
        let chosen = select();
        if (chosen.row && !add([chosen.row])) {
          // An import or device sync may have inserted this immutable receipt.
          chosen = select();
          if (chosen.row) add([chosen.row]);
        }
        if (chosen.draft) write(path('draft', chosen.id), chosen.draft);
        if (chosen.row) {
          try { unlinkSync(path('draft', chosen.id)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        return chosen.id;
      });
    },
    saveDraft(draft) {
      if (existsSync(path('entry', draft.id))) return;
      const dest = path('draft', draft.id);
      const prev = readable(dest, 'draft');
      if (prev?.record.edit > draft.record.edit || prev?.record.edit === draft.record.edit && prev.elapsedMs > draft.elapsedMs) return;
      write(dest, draft);
    },
    finish(state) {
      const row = personalRecord(state);
      add([row]);
      try { unlinkSync(path('draft', row.id)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  };
  return journal;
}

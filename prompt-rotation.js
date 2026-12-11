import {createHash, randomUUID} from 'node:crypto';
import {readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const hash = (text) => createHash('sha256').update(text).digest('hex');

function readIndex(path) {
  try {
    const content = readFileSync(path, 'utf8');
    const payload = content.slice(65);
    if (content[64] === '\n' && hash(payload) === content.slice(0, 64)) return JSON.parse(payload);
  } catch { /* The room files are sufficient to rebuild the index. */ }
}

function writeIndex(path, rooms) {
  const next = path + '.' + randomUUID() + '.new';
  try {
    const payload = JSON.stringify(rooms);
    writeFileSync(next, hash(payload) + '\n' + payload, {mode:0o600, flag:'wx'});
    renameSync(next, path);
  } catch {
    try { unlinkSync(next); } catch { /* Read-only data directories can still serve existing rooms. */ }
  }
}

function fileStamp(path) {
  let s;
  try { s = statSync(path, {bigint:true}); } catch { return ''; }
  // A copied backup may keep the byte length and mtime. Use the actual file
  // identity and change time too. Coarse or unavailable timestamps force a read.
  if (!s.ino || !s.ctimeNs || (s.ctimeNs % 1000000000n === 0n && s.mtimeNs % 1000000000n === 0n)) return '';
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');
}

export function restoreRotation(root, useIndex = true) {
  const indexPath = join(root, '.prompt-rotation-v1.index');
  const cached = useIndex && readIndex(indexPath);
  const rooms = Object.create(null);
  let dirty = !cached, latestFile, rotation;
  for (const file of readdirSync(root)) {
    if (!/^[a-z0-9]{10}\.json$/.test(file)) continue;
    const path = join(root, file);
    try {
      const stamp = fileStamp(path);
      let info = cached?.[file], saved;
      if (!stamp || !info || info.stamp !== stamp) {
        const data = JSON.parse(readFileSync(path, 'utf8'));
        saved = data.promptRotation;
        const sequence = Number.isSafeInteger(saved?.sequence) && saved.sequence > 0 ? saved.sequence : 0;
        info = {stamp, sequence};
        if (!sequence && Array.isArray(data.used) && data.used.length) {
          info.used = data.used;
          info.time = data.round?.startAt ?? data.updatedAt;
        }
        dirty = true;
      }
      rooms[file] = info;
      if (info.sequence > (rooms[latestFile]?.sequence ?? 0)) {
        latestFile = file;
        rotation = saved;
      }
    } catch { /* Unreadable rooms are retried on the next startup. */ }
  }
  if (latestFile && !rotation) {
    // Verify the selected room against its durable contents. Other unchanged
    // rooms need no JSON read. A concurrent restore can force one full rescan.
    try { rotation = JSON.parse(readFileSync(join(root, latestFile), 'utf8')).promptRotation; } catch { /* A full read can select the next room. */ }
    if (rotation?.sequence !== rooms[latestFile].sequence) return restoreRotation(root, false);
  }
  const files = Object.keys(rooms);
  if ((files.length || cached) && (dirty || files.length !== Object.keys(cached).length)) writeIndex(indexPath, rooms);
  if (rotation) return rotation;
  const previous = Object.values(rooms).filter((r) => r.used).sort((a,b) => a.time - b.time).flatMap((r) => r.used);
  return {sequence:0, race:previous.filter((id) => /^m\d+$/.test(id)), relay:previous.filter((id) => /^w[2-8]-\d+$/.test(id))};
}

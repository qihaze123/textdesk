import { difficultyOf } from './session-labels.js';

export const isReviewChar = (c) => typeof c === 'string' && /^[\p{L}\p{N}]$/u.test(c);
const maxTargets = 6;

// Use the expected text only. A fresh array keeps validation failures in an edit batch atomic.
export function noteMistake(previous = [], glyphs, index) {
  const char = glyphs[index];
  if (!isReviewChar(char)) return previous;
  const found = previous.findIndex((item) => item.char === char);
  if (found >= 0) return previous.map((item, i) => i === found ? { ...item, count: item.count + 1 } : item);
  let start = index, end = index + 1;
  while (start > 0 && index - start < 8 && isReviewChar(glyphs[start - 1])) start--;
  while (end < glyphs.length && end - index <= 8 && isReviewChar(glyphs[end])) end++;
  return [...previous, { char, count: 1, phrase: glyphs.slice(start, end).join('') }];
}

export function mergeMistakes(groups) {
  const merged = new Map();
  for (const entries of groups) for (const entry of entries ?? []) {
    const count = (merged.get(entry.char)?.count ?? 0) + entry.count;
    merged.set(entry.char, { ...entry, count });
  }
  return [...merged.values()];
}

export function checkedMistakes(entries, errors) {
  if (entries === undefined) return;
  if (!Array.isArray(entries) || entries.length > 512) throw new Error('错字记录格式有误。');
  let count = 0;
  const seen = new Set();
  return entries.map((item) => {
    if (!isReviewChar(item?.char) || seen.has(item.char) || !Number.isSafeInteger(item.count) || item.count < 1 ||
        typeof item.phrase !== 'string' || item.phrase.length > 34 || !/^[\p{L}\p{N}]+$/u.test(item.phrase) ||
        !item.phrase.includes(item.char) || (count += item.count) > errors) throw new Error('错字记录格式有误。');
    seen.add(item.char);
    return { char: item.char, count: item.count, phrase: item.phrase };
  });
}

export function validTargets(targets) {
  return Array.isArray(targets) && targets.length > 0 && targets.length <= maxTargets &&
    targets.every(isReviewChar) && new Set(targets).size === targets.length;
}

function orderedHistory(records, level) {
  const byTime = records.filter((r) => (!level || r.difficulty === level) && (r.mistakes?.length || r.reviewChars?.length))
    .sort((a, b) => a.endedAt - b.endedAt || a.id.localeCompare(b.id));
  if (!byTime.some((r) => r.reviewSource)) return byTime;
  const index = new Map(byTime.map((r, i) => [r.id, i]));
  if (!byTime.some((r, i) => index.get(r.reviewSource) >= i)) return byTime;
  // Keep the timestamp order except where a linked device dated a drill before its source.
  const delayed = new Map(), emitted = new Set(), ordered = [];
  function append(row) {
    const next = [row];
    while (next.length) {
      const entry = next.pop();
      if (emitted.has(entry.id)) continue;
      emitted.add(entry.id);
      ordered.push(entry);
      const children = delayed.get(entry.id);
      if (children) for (let i = children.length - 1; i >= 0; i--) next.push(children[i]);
    }
  }
  for (const row of byTime) {
    if (index.has(row.reviewSource) && !emitted.has(row.reviewSource)) {
      if (!delayed.has(row.reviewSource)) delayed.set(row.reviewSource, []);
      delayed.get(row.reviewSource).push(row);
    } else append(row);
  }
  // Imported circular references have no provable order. Still keep all their records.
  if (ordered.length < byTime.length) for (const row of byTime) if (!emitted.has(row.id)) append(row);
  return ordered;
}

export function reviewQueue(records, level) {
  const pending = new Map();
  for (const row of orderedHistory(records, level)) {
    const missed = new Set();
    for (const item of row.mistakes ?? []) {
      const key = row.difficulty + '-' + item.char;
      missed.add(item.char);
      pending.set(key, { ...item, count: (pending.get(key)?.count ?? 0) + item.count, difficulty: row.difficulty, last: row.endedAt });
    }
    if (row.mode === 'review' && row.status === 'completed') {
      for (const char of row.reviewChars) if (!missed.has(char)) pending.delete(row.difficulty + '-' + char);
    }
  }
  return [...pending.values()].sort((a, b) => b.count - a.count || b.last - a.last || a.char.localeCompare(b.char, 'zh-CN'));
}

export function reviewSet(records, level, sourceId) {
  if (!sourceId) return {pending:reviewQueue(records, level)};
  const source = records.find((r) => r.id === sourceId);
  if (!source) return {missing:true, pending:[]};
  const original = reviewQueue([source], source.difficulty);
  const targets = new Set(original.map((item) => item.char)), learned = new Set(), tried = new Map();
  for (const r of records) {
    if (r.id === source.id || r.mode !== 'review' || r.status !== 'completed' || r.difficulty !== source.difficulty) continue;
    // Older backups identify subsequent drills by timestamp alone.
    if (r.reviewSource !== source.id && r.endedAt <= source.endedAt) continue;
    const missed = new Set((r.mistakes ?? []).map((m) => m.char));
    for (const char of r.reviewChars ?? []) {
      if (!targets.has(char)) continue;
      if (!missed.has(char)) learned.add(char);
      else tried.set(char, Math.max(tried.get(char) ?? 0, r.endedAt));
    }
  }
  const pending = original.filter((item) => !learned.has(item.char))
    .sort((a, b) => (tried.get(a.char) ?? -1) - (tried.get(b.char) ?? -1));
  return {source, original, pending};
}

export function reviewStatus(set) {
  if (set.missing) return '此设备还没有原局战绩';
  if (!set.source) return set.pending.length ? '本档待练 ' + set.pending.length + ' 个字' : '本档错字已练清';
  const total = set.original.length;
  if (!total) return set.source.errors ? '这局只保存了差错次数' : '这局没有错字';
  return '原局已练清 ' + (total - set.pending.length) + ' / ' + total + ' 个错字';
}

export function reviewAfter(records, row) {
  const available = records.some((r) => r.id === row.id) ? records : [...records,row];
  return reviewSet(available, row.difficulty, row.mode === 'review' ? row.reviewSource : row.id);
}

export function reviewNextLabel(set) {
  if (!set.pending.length) return '';
  if (set.source && set.pending.length === set.original.length) return '复练本局错字';
  return (set.source ? '继续原局复练' : '继续复练') + ' · 剩余 ' + set.pending.length + ' 字';
}

export function reviewPlan(pending, sourceId, char) {
  const first = char === undefined ? pending[0] : pending.find((item) => item.char === char);
  if (!first) return null;
  const difficulty = difficultyOf(first.difficulty);
  const targets = char === undefined ? pending.filter((t) => difficultyOf(t.difficulty) === difficulty).slice(0, maxTargets) : [first];
  const reviewChars = targets.map((t) => t.char);
  const text = [...new Set(targets.map((t) => t.phrase))].join('，') + '。';
  return { difficulty, prompt: { id:'review', title:'错字复练 · ' + reviewChars.join('、'), text, reviewChars,
    ...(sourceId && {reviewSource:sourceId}) } };
}

export const mistakeLabel = (entries) => entries.map(({ char, count }) => char + ' ×' + count).join('　');

export function memberResult(result, self) {
  if (!result?.ranking) return result;
  const ranking = result.ranking.map((row) => {
    if (row.id === self || !row.mistakes) return row;
    const { mistakes, ...publicScore } = row;
    return publicScore;
  });
  return { ...result, ranking };
}

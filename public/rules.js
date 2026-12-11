const punctuation = new Map(Object.entries({
  '，': ',', '。': '.', '！': '!', '？': '?', '：': ':', '；': ';',
  '“': '"', '”': '"', '‘': "'", '’': "'", '（': '(', '）': ')',
  '［': '[', '］': ']', '　': ' '
}));

export const chars = (text) => Array.from(text.normalize('NFC'));
export const maxCommitLength = 512;

// The server can have observed a newer composition than the last committed
// character, especially after a clock correction or a change of terminal.
export function nextInputSequence(previous, typing, ownDraft, now = Date.now()) {
  return Math.max(now * 1000, Math.max(previous, typing?.edit ?? 0, typing?.draftSeq ?? 0, ownDraft?.seq ?? 0) + 1);
}

export function acceptsDraft(previous, next) {
  if (!Number.isSafeInteger(next.seq) || next.seq < 0) return false;
  if (!previous || (previous.turn ?? null) !== (next.turn ?? null)) return true;
  return next.seq > previous.seq || (next.seq === previous.seq && Boolean(previous.text) && !next.text);
}
const match = (a, b) => a !== undefined && b !== undefined &&
  (punctuation.get(a) ?? a) === (punctuation.get(b) ?? b);

const isPunctuation = (value) => /^\p{P}$/u.test(value ?? '');

const englishWord = /\p{Nd}*\p{Script=Latin}[\p{Script=Latin}\p{M}\p{Nd}]*(?:(?:[\p{Pd}_.'’/][\p{Script=Latin}\p{Nd}]|[+#]+)[\p{Script=Latin}\p{M}\p{Nd}]*)*/gu;
const countsAsCharacter = (glyph) => /[\p{L}\p{N}]/u.test(glyph);

export function skippedTypingPositions(glyphs) {
  const skipped = new Set();
  let index = 0, offset = 0;
  for (const word of glyphs.join('').matchAll(englishWord)) {
    while (offset < word.index) offset += glyphs[index++].length;
    const end = word.index + word[0].length;
    while (offset < end) {
      skipped.add(index);
      offset += glyphs[index++].length;
    }
  }
  if (skipped.size) glyphs.forEach((glyph, index) => { if (/^\p{Zs}$/u.test(glyph)) skipped.add(index); });
  return skipped;
}

export function nextRequiredPosition(target, position, skipped) {
  while (skipped?.has(position) || isPunctuation(target[position])) position++;
  return position;
}

function evaluateEdit(text, position, previous, input, stopOnError, onMistake, skipEnglish) {
  const target = chars(text);
  const skipped = skipEnglish ? skippedTypingPositions(target) : undefined;
  const value = chars(input);
  const old = chars(previous);
  let changedAt = 0;
  while (changedAt < old.length && old[changedAt] === value[changedAt]) changedAt++;

  let accepted = 0;
  let next = position;
  let expected = position;
  let errors = 0;
  for (const [i, char] of value.entries()) {
    const required = nextRequiredPosition(target, expected, skipped);
    if (skipped && match(target[required], char)) expected = required;
    else if (skipped || isPunctuation(char)) {
      const optional = target.slice(expected, required).findIndex((glyph) => match(glyph, char));
      if (optional !== -1) expected += optional;
      else if (!isPunctuation(char)) expected = required;
    } else expected = required;
    if (match(target[expected], char)) {
      if (accepted === i) {
        accepted++;
        next = expected + 1;
      }
    } else if (i >= changedAt) {
      errors++;
      onMistake?.(target, expected);
      if (stopOnError) break;
    }
    expected++;
  }
  if (accepted && nextRequiredPosition(target, next, skipped) === target.length) next = target.length;
  return { position: next, wrong: next === target.length ? '' : value.slice(accepted).join(''), errors, accepted };
}

export function judgeEdit(text, position, previous, input, onMistake, skipEnglish = false) {
  const { position: next, wrong, errors } = evaluateEdit(text, position, previous, input, false, onMistake, skipEnglish);
  return { position: next, wrong, errors };
}

export function judgeCommit(text, position, input, onMistake, skipEnglish = false) {
  const { position: next, wrong, errors, accepted } = evaluateEdit(text, position, '', input, true, onMistake, skipEnglish);
  return { position: next, mistake: Boolean(wrong), errors, accepted };
}

export function correctCount(text, position = Infinity, skipEnglish = false) {
  const glyphs = chars(text);
  const skipped = skipEnglish ? skippedTypingPositions(glyphs) : undefined;
  return glyphs.slice(0, position).filter((glyph, index) => !skipped?.has(index) && countsAsCharacter(glyph)).length;
}

export function progressCount(text, position, skipEnglish) {
  return skipEnglish ? correctCount(text, position, true) : Math.min(position, chars(text).length);
}

export function speed(count, ms) {
  return ms > 0 ? count * 60000 / ms : 0;
}

export function playerTiming(row) {
  if (!row.turns?.length) return {count:row.progress ?? row.count, ms:row.ms, value:row.value};
  // Older interrupted relays only summed completed legs. Their individual
  // legs still carry the actual elapsed time, with null for an unstarted leg.
  let count = 0, ms = 0;
  for (const turn of row.turns) { count += turn.count; ms += turn.ms ?? 0; }
  return {count, ms, value:speed(count, ms)};
}

// Keep the confirmed prefix in the native editor so the IME retains its context.
export function judgeBuffer(target, position, prefix, value, composed = false, skipEnglish = false) {
  const cleaned = value.replace(/[\p{Cc}\p{Cf}]/gu, '').normalize('NFC');
  let text = cleaned.startsWith(prefix) ? cleaned.slice(prefix.length) :
    prefix.startsWith(cleaned) ? '' : cleaned;
  if (composed && prefix && text.startsWith(prefix) && text.length > prefix.length) {
    const novel = text.slice(prefix.length);
    // Some IMEs return an expanded phrase that includes the text just confirmed.
    const normal = judgeCommit(target, position, text, undefined, skipEnglish);
    const replay = judgeCommit(target, position, novel, undefined, skipEnglish);
    if (normal.position === position && replay.position > position && !replay.errors) {
      text = novel;
    }
  }
  text = chars(text).slice(0, maxCommitLength).join('');
  const { accepted, ...judged } = judgeCommit(target, position, text, undefined, skipEnglish);
  const nextPrefix = prefix + chars(text).slice(0, accepted).join('');
  return { ...judged, text, prefix: nextPrefix, value: nextPrefix };
}

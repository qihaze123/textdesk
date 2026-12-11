import words from './input-words.js';
import { xiaohe } from './composer.js';
import { chars, nextRequiredPosition, skippedTypingPositions } from './rules.js';

// Use the same offline spellings as the candidate list, including alternative pronunciations.
const byWord = new Map();
for (const [sound, group] of words) {
  for (const word of group.split(' ')) {
    if (!byWord.has(word)) byWord.set(word, []);
    byWord.get(word).push(sound);
  }
}
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh-CN', {granularity:'word'}) : null;

function contextAt(letters, at) {
  if (segmenter) {
    const offset = letters.slice(0, at).join('').length;
    const part = segmenter.segment(letters.join('')).containing(offset);
    if (part && byWord.has(part.segment) && [...part.segment].length > 1) {
      return {word:part.segment, index:[...part.segment.slice(0, offset - part.index)].length};
    }
    if (part && part.segment === letters[at]) return;
  }
  // Older browsers may not have a word segmenter. The bundled index contains
  // words up to eight characters and never contains a punctuation mark.
  for (let length = Math.min(8, letters.length); length >= 2; length--) {
    const lastStart = Math.min(at, letters.length - length);
    for (let start = Math.max(0, at - length + 1); start <= lastStart; start++) {
      const word = letters.slice(start, start + length).join('');
      if (byWord.has(word)) return {word, index:at - start};
    }
  }
}

export function characterReadings(letters, at) {
  const context = contextAt(letters, at);
  const single = byWord.get(letters[at]) ?? [];
  const sounds = context ? [...new Set(byWord.get(context.word).map((s) => s.split(' ')[context.index]))] : single;
  return {word:context?.word, sounds, alternatives:single.filter((s) => !sounds.includes(s))};
}

export function readingHint(text, position, skipEnglish = false) {
  const letters = chars(text);
  const at = nextRequiredPosition(letters, position, skipEnglish ? skippedTypingPositions(letters) : undefined);
  const character = letters[at];
  if (!character) return {title:'当前字怎么打', lines:['这段已经打完了。']};
  const title = '当前字「' + character + '」';
  if (!/\p{Script=Han}/u.test(character)) return {title, lines:['切到系统输入法，按正文直接输入这个字符。']};
  const {word, sounds, alternatives} = characterReadings(letters, at);
  if (!sounds.length) return {title, lines:['内置词库暂未收录这个字的读音。']};
  const keys = (s) => '全拼 ' + s + '　小鹤 ' + xiaohe(s);
  const lines = word ? ['词语「' + word + '」'] : [];
  lines.push(...sounds.map(keys));
  if (alternatives.length) lines.push('单字另读', ...alternatives.map(keys));
  return {title, lines};
}

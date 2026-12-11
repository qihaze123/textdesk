import { normalizeXiaohe, xiaohe } from './composer.js';
import { characterReadings } from './reading-hint.js';
import { chars, judgeCommit, nextRequiredPosition, skippedTypingPositions } from './rules.js';
import { xiaoheKeyMode } from './session-labels.js';

function currentGlyph(text, position, skipEnglish) {
  const glyphs = chars(text);
  const index = nextRequiredPosition(glyphs, position, skipEnglish ? skippedTypingPositions(glyphs) : undefined);
  const character = glyphs[index];
  const codes = character && /\p{Script=Han}/u.test(character)
    ? characterReadings(glyphs, index).sounds.map(xiaohe) : [];
  return {glyphs, index, character, codes};
}

export function judgeXiaoheKeys(text, position, input, onMistake, skipEnglish = false) {
  const {glyphs, index, character, codes} = currentGlyph(text, position, skipEnglish);
  if (!character || !input) return {position, mistake:false, errors:0, accepted:0};
  const keys = input.toLowerCase();
  if (/^[a-z]{2}$/.test(keys) && codes.includes(normalizeXiaohe(keys))) {
    return judgeCommit(text, position, character, onMistake, skipEnglish);
  }
  // Digits and symbols have no Pinyin. Optional punctuation still works.
  if (chars(input).length === 1 && (!codes.length || /^\p{P}$/u.test(input))) {
    return judgeCommit(text, position, input, onMistake, skipEnglish);
  }
  onMistake?.(glyphs, index);
  return {position, mistake:true, errors:1, accepted:0};
}

export class XiaoheKeys {
  mode = xiaoheKeyMode;
  code = '';

  get draft() { return this.code; }
  reset() { this.code = ''; }

  key(key, text, position, skipEnglish) {
    if (this.code && (key === 'Backspace' || key === 'Escape')) {
      this.reset();
      return '';
    }
    if (chars(key).length !== 1) return null;
    const {codes} = currentGlyph(text, position, skipEnglish);
    if (!codes.length || !/^[a-z]$/i.test(key)) {
      this.reset();
      return key;
    }
    if (!this.code) {
      this.code = key.toLowerCase();
      return '';
    }
    const pair = this.code + key.toLowerCase();
    this.reset();
    return pair;
  }
}

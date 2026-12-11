import words from './input-words.js';

const finals = {
  iu:'q', ei:'w', uan:'r', ue:'t', ve:'t', un:'y', uo:'o', ie:'p', ong:'s', iong:'s',
  ai:'d', en:'f', eng:'g', ang:'h', an:'j', ing:'k', uai:'k', iang:'l', uang:'l',
  ou:'z', ia:'x', ua:'x', ao:'c', ui:'v', in:'b', iao:'n', ian:'m'
};
const initials = { sh:'u', ch:'i', zh:'v' };
export function xiaohe(sound) {
  if (/^[aoe]/.test(sound)) return sound.length === 2 ? sound : sound[0] + (finals[sound] ?? sound[0]);
  const head = sound.match(/^(zh|ch|sh|.)/)[0], tail = sound.slice(head.length);
  return (initials[head] ?? head) + (finals[tail] ?? tail);
}

const indices = new Map();
function indexFor(mode) {
  if (indices.has(mode)) return indices.get(mode);
  const index = new Map();
  for (const [reading, options] of words) {
    const sounds = reading.split(' ');
    const keys = mode === 'xiaohe' ? sounds.map(xiaohe) : sounds;
    const code = keys.join('');
    let entries = index.get(code);
    if (!entries) { entries = []; index.set(code, entries); }
    entries.push({ split: keys.join("'"), words: options.split(' ') });
  }
  indices.set(mode, index);
  return index;
}

const zeroAliases = { ad:'ai', aj:'an', ac:'ao', ew:'ei', ef:'en', oz:'ou' };
export function normalizeXiaohe(code) {
  return code.replace(/../g, (pair) => zeroAliases[pair] ?? (/^[jqxy]v$/.test(pair) ? pair[0] + 'u' : pair));
}

function boundaries(code) {
  const positions = [];
  let letters = 0;
  for (const c of code) { if (c === "'") positions.push(letters); else letters++; }
  return positions;
}

// The index is shared by all rounds. Candidate order never depends on the target text.
export class Composer {
  code = '';
  page = 0;
  options = [];
  consumed = 0;
  constructor(mode) {
    this.mode = mode;
    this.index = indexFor(mode);
  }

  get draft() {
    const code = this.code.toLowerCase();
    return this.mode === 'xiaohe' ? (code.replaceAll("'", '').match(/.{1,2}/g) ?? []).join("'") : code;
  }
  get choices() { return this.options.slice(this.page * 5, this.page * 5 + 5); }
  get pages() { return Math.ceil(this.options.length / 5); }
  reset() { this.edit(''); }

  edit(code) {
    this.code = code;
    this.page = 0;
    this.options = [];
    this.consumed = 0;
    // An unlisted phrase can still be selected word by word from left to right.
    const lowercase = code.toLowerCase();
    for (let length = lowercase.length; length > 0; length--) {
      const raw = lowercase.slice(0, length).replace(/'+$/, '');
      const letters = raw.replaceAll("'", '');
      const key = this.mode === 'xiaohe' ? normalizeXiaohe(letters) : letters;
      const groups = this.index.get(key);
      if (!groups || this.mode === 'xiaohe' && key.length % 2) continue;
      const breaks = boundaries(raw);
      const found = groups.filter((group) => breaks.every((i) => boundaries(group.split).includes(i)));
      if (!found.length) continue;
      this.options = [...new Set(found.flatMap((group) => group.words))];
      this.consumed = length;
      break;
    }
  }

  choose(index = 0) {
    const word = this.choices[index];
    if (word) this.edit(this.code.slice(this.consumed).replace(/^'+/, ''));
    return word ?? '';
  }

  // null delegates a key to the ordinary editor. An empty string is an uncommitted edit.
  key(key) {
    if (/^[a-zü]$/i.test(key)) {
      if (this.code.length < 32) this.edit(this.code + key.replace('ü', 'v').replace('Ü', 'V'));
      return '';
    }
    if (!this.code) return null;
    if (key === "'") { if (!this.code.endsWith("'") && this.code.length < 32) this.edit(this.code + key); return ''; }
    if (key === 'Backspace') { this.edit(this.code.slice(0, -1)); return ''; }
    if (key === 'Escape') { this.reset(); return ''; }
    if (key === 'Enter') { const literal = this.code; this.reset(); return literal; }
    if (key === '-' || key === 'PageUp') { this.page = Math.max(0, this.page - 1); return ''; }
    if (key === '=' || key === 'PageDown') { this.page = Math.max(0, Math.min(this.pages - 1, this.page + 1)); return ''; }
    if (key === ' ' || /^[1-5]$/.test(key)) return this.choose(key === ' ' ? 0 : Number(key) - 1);
    return null;
  }
}

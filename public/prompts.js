import { technicalPrompts } from './long-prompts.js';
import { difficultyNames, difficultyOf } from './session-labels.js';

function promptKey(id) {
  return typeof id === 'string' ? id.replace(/^w[2-8]-/, 'w') : '';
}

const catalog = Object.fromEntries(Object.keys(difficultyNames).map((level) => {
  const {race, relay} = technicalPrompts[level];
  // Distinct IDs prevent old room and practice rotations from counting new texts as seen.
  const id = (index) => 'tech-' + level + '-' + index;
  return [level, {
    race: race.map(([title, text], index) => ({ id: 'm' + id(index), title, text })),
    relay: relay.map(([title, lines], index) => ({ id: 'w' + id(index), title, lines }))
  }];
}));

export function nextPrompt(mode, count, history, difficulty = 'easy', random = Math.random) {
  const relay = mode === 'relay';
  const pool = catalog[difficultyOf(difficulty)][relay ? 'relay' : 'race'];
  const ids = new Set(pool.map((item) => item.id));
  const known = (Array.isArray(history) ? history : []).map(promptKey).filter((id) => ids.has(id));
  // Keep the last complete round followed by the current partial round. The
  // same array format also accepts partially completed rotations.
  const size = pool.length;
  let previous = known.length >= size ? known.slice(0,size) : [];
  let current = known.slice(previous.length);
  if (new Set(previous).size !== previous.length || new Set(current).size !== current.length || current.length >= size) {
    const distinct = [...new Set(known.reverse())].reverse();
    previous = distinct.length === size ? distinct : [];
    current = distinct.slice(previous.length);
  }
  const blocked = new Set([...previous, ...current].slice(-Math.floor(size * .75)));
  for (const id of current) blocked.add(id);
  let choices = pool.filter(({id}) => !blocked.has(id));
  if (previous.length && !current.length && choices.length > 1) choices = choices.filter(({id}) => id !== previous[0]);
  const item = choices[Math.floor(random() * choices.length)] ?? choices[0];
  const round = [...current, item.id];
  const prompt = relay ? { ...item, id: 'w' + count + '-' + item.id.slice(1), lines: item.lines.slice(0, count * 2) } : { ...item };
  return {prompt, used:round.length === size ? round : [...previous, ...round]};
}

export function choosePrompt(mode, count, used) {
  return nextPrompt(mode, count, used).prompt;
}

const practiceTitles = new Map(Object.entries(catalog).flatMap(([difficulty, {race}]) =>
  race.map(({title,id}) => [title, {id, difficulty}])));
const practiceHistory = (saved) => Array.isArray(saved) ? {easy:saved} : saved ?? {};

// Keep only the latest receipt per known material. Pages of device sync may
// arrive out of order. The next draw orders them once, under its normal lock.
export function rememberPracticeRecords(saved, rows) {
  const history = practiceHistory(saved);
  const pending = {...history.imported};
  const local = new Map();
  let changed = false;
  for (const row of rows) {
    if (row.mode !== 'solo' || !Object.hasOwn(catalog, row.difficulty)) continue;
    const {difficulty, endedAt} = row;
    const entry = practiceTitles.get(row.title);
    if (entry?.difficulty !== difficulty || !Number.isSafeInteger(endedAt) || endedAt < 0) continue;
    const {id} = entry;
    if (!local.has(difficulty)) local.set(difficulty, new Set(Array.isArray(history[difficulty]) ? history[difficulty] : []));
    if (local.get(difficulty).has(id) || (pending[difficulty]?.[id] ?? -1) >= endedAt) continue;
    if (pending[difficulty] === history.imported?.[difficulty]) pending[difficulty] = {...pending[difficulty]};
    pending[difficulty][id] = endedAt;
    changed = true;
  }
  return changed ? {...history, imported:pending} : saved;
}

export function drawPractice(saved, difficulty, random = Math.random) {
  const history = practiceHistory(saved);
  const pending = history.imported?.[difficulty];
  let used = history[difficulty];
  if (pending) {
    const local = [...new Set([...(Array.isArray(used) ? used : [])].reverse())].reverse();
    const seen = new Set(local);
    const additional = Object.entries(pending).filter(([id]) => !seen.has(id))
      .sort(([a,x], [b,y]) => x - y || a.localeCompare(b)).map(([id]) => id);
    if (additional.length) used = [...additional, ...local];
  }
  const draw = nextPrompt('race', 1, used, difficulty, random);
  const updated = {...history, [difficulty]:draw.used};
  if (pending) {
    const other = {...history.imported};
    delete other[difficulty];
    if (Object.keys(other).length) updated.imported = other;
    else delete updated.imported;
  }
  return {prompt:draw.prompt, used:updated};
}

export function drawPrompt(rotation, mode, count, difficulty = 'easy') {
  const level = difficultyOf(difficulty);
  const key = level === 'easy' ? mode : mode + ':' + level;
  const { prompt, used } = nextPrompt(mode, count, rotation?.[key], level);
  return { prompt, rotation: { ...rotation, sequence: (rotation?.sequence ?? 0) + 1, [key]: used } };
}

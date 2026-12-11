import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawPractice, drawPrompt, nextPrompt, rememberPracticeRecords } from '../public/prompts.js';
import { difficultyNames, readingSources } from '../public/session-labels.js';

const size = 24;
const recentWindow = 18;
const modes = ['race', 'relay'];
const levels = Object.keys(difficultyNames);
const normalize = (text) => text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');

test('192 套技术题可以重建，跨模式和难度无重名、重复开头或重复整句', () => {
  const build = fileURLToPath(new URL('../scripts/build-catalog.js', import.meta.url));
  execFileSync(process.execPath, [build, '--check']);
  const titles = new Map(), openings = new Map(), segments = new Map(), sentences = new Map();
  function unique(map, value, title) {
    assert(value.length > 0);
    assert(!map.has(value), title + ' 与 ' + map.get(value) + ' 重复：' + value);
    map.set(value, title);
  }
  for (const level of levels) {
    for (const mode of modes) {
      let used = [];
      for (let i = 0; i < size; i++) {
        const draw = nextPrompt(mode, 8, used, level, () => 0);
        used = draw.used;
        const { title, text, lines } = draw.prompt;
        assert.deepEqual(readingSources(draw.prompt), []);
        if (mode === 'relay') {
          for (let seatCount = 2; seatCount < 8; seatCount++) {
            const prefix = nextPrompt(mode, seatCount, used.slice(0,-1), level, () => 0).prompt;
            assert.deepEqual(prefix.lines, lines.slice(0, seatCount * 2));
          }
        }
        unique(titles, normalize(title), title);
        const passages = lines ?? [text];
        unique(openings, normalize(passages[0]).slice(0, 6), title);
        for (const passage of passages) {
          const beginning = normalize(passage).slice(0, 10);
          const pool = level + ':' + mode;
          const earlier = segments.get(beginning);
          assert(!earlier || earlier.pool === pool, title + ' 与 ' + earlier?.title + ' 的片段开头重复：' + beginning);
          segments.set(beginning, { pool, title });
          for (const sentence of passage.split(/[。！？；]/).filter(Boolean)) {
            unique(sentences, normalize(sentence), title);
          }
        }
      }
      assert.equal(used.length, size);
      assert.equal(nextPrompt(mode, 8, used, level, () => .9999).used.length, size + 1);
    }
  }
  assert.equal(titles.size, 192);
  assert.equal(openings.size, 192);
});

test('八个题池互不串档，跨循环、保存与人数变化仍覆盖最近 18 局', () => {
  const rows = new Map();
  const rounds = new Map();
  let rotation;
  for (let i = 0; i < size * 3; i++) {
    for (const level of levels) {
      for (const mode of modes) {
        const key = mode + ':' + level;
        const { prompt, rotation: updated } = drawPrompt(rotation, mode, 2 + i % 7, level);
        rotation = JSON.parse(JSON.stringify(updated));
        const recent = rows.get(key) ?? [];
        assert(!recent.includes(prompt.title), key + ' 在最近 18 局内复现');
        if (mode === 'relay') assert.equal(prompt.lines.length, 2 * (2 + i % 7));
        rows.set(key, [...recent, prompt.title].slice(-recentWindow));
        const titles = rounds.get(key) ?? [];
        titles.push(prompt.title);
        if (titles.length % size === 0) {
          assert.equal(new Set(titles.slice(-size)).size, size);
          if (titles.length > size) assert.notEqual(titles.at(-size), titles.at(-size * 2));
        }
        rounds.set(key, titles);
      }
    }
  }
  // The sampler previously used this random boundary to return the penultimate item.
  let used = [], first;
  for (let i = 0; i < size; i++) {
    const draw = nextPrompt('race', 2, used, 'hard', () => 0);
    first ??= draw.prompt.id;
    used = draw.used;
  }
  assert.notEqual(nextPrompt('race', 2, used, 'hard', () => .9999).prompt.id, first);
});

test('旧题轮换升级后抽完全部技术题，切换接力人数也不重复', () => {
  for (const oldSize of [24,32,100]) for (const mode of modes) for (const level of levels) {
    const key = mode === 'race' ? 'm' : 'w';
    const stem = level === 'easy' ? '' : 'v2-' + level + '-';
    let history = Array.from({length:oldSize}, (_, i) => key + (mode === 'relay' ? '3-' : '') + stem + i);
    if (oldSize === 32) history.push(...history.slice(9, 18).reverse());
    const expected = new Set(Array.from({length:size}, (_, i) => key + 'tech-' + level + '-' + i));
    for (let i = 0; i < size; i++) {
      const next = nextPrompt(mode, 2 + i % 7, JSON.parse(JSON.stringify(history)), level);
      assert(expected.delete(next.prompt.id.replace(/^w[2-8]-/, 'w')));
      history = next.used;
    }
    assert.equal(expected.size, 0);
    assert.equal(history.length, size);
  }
});

test('任意两套题的连续 12 字片段重合低于一成，魔鬼接力低于百分之三', () => {
  const occurrences = new Map();
  for (const level of levels) {
    for (const mode of modes) {
      let used = [];
      for (let i = 0; i < size; i++) {
        const draw = nextPrompt(mode, 8, used, level, () => 0);
        used = draw.used;
        const { title, text, lines } = draw.prompt;
        const phrases = new Set();
        for (const passage of lines ?? [text]) {
          for (const sentence of passage.split(/[。！？；]/)) {
            const letters = Array.from(normalize(sentence));
            for (let start = 0; start <= letters.length - 12; start++) {
              phrases.add(letters.slice(start, start + 12).join(''));
            }
          }
        }
        const devilRelay = mode === 'relay' && level === 'devil';
        const counts = new Map();
        const current = {title, size:phrases.size, devilRelay};
        for (const phrase of phrases) {
          const earlier = occurrences.get(phrase);
          if (!earlier) occurrences.set(phrase, [current]);
          else {
            for (const item of earlier) counts.set(item, (counts.get(item) ?? 0) + 1);
            earlier.push(current);
          }
        }
        for (const [earlier, shared] of counts) {
          const ratio = shared / Math.min(phrases.size, earlier.size);
          const limit = devilRelay && earlier.devilRelay ? 0.03 : 0.1;
          assert(ratio < limit, title + ' 与 ' + earlier.title + ' 的连续 12 字片段重合比例为 ' + ratio);
        }
      }
    }
  }
});

test('分批同步按技术题名补回单练轮换，原设备的近期顺序优先', () => {
  const original = [];
  const records = (level, count) => {
    const rows = [];
    let used = [];
    for (let i = 0; i < count; i++) {
      const pick = nextPrompt('race',1,used,level,()=>0);
      used = pick.used;
      rows.push({mode:'solo', difficulty:level, title:pick.prompt.title, endedAt:i+1});
    }
    return rows;
  };
  const easy = records('easy',size), hard = records('hard',4);
  const ignored = [{...easy[0], mode:'review'}, {...easy[0], mode:'race'}, {...easy[0], difficulty:'hard'},
    {...easy[0], title:'别的材料'}];
  assert.equal(rememberPracticeRecords(original, ignored), original);
  const saved = {easy:['mtech-easy-2','mtech-easy-19'], medium:['mv2-medium-2']};
  const staged = rememberPracticeRecords(saved, [...hard,...easy.slice(10)]);
  const all = rememberPracticeRecords(staged, easy.slice(0,10));
  assert.deepEqual(all, rememberPracticeRecords(saved, [...easy,...hard]));
  assert.equal(rememberPracticeRecords(all, easy), all);
  const newer = rememberPracticeRecords(all, [{...easy[0], endedAt:88}]);
  assert.equal(all.imported.easy['mtech-easy-0'], 1);
  const first = drawPractice(newer,'easy',()=>0);
  assert.deepEqual(first.used.easy.slice(-4,-1), ['mtech-easy-0', ...saved.easy]);
  assert(!first.used.easy.slice(-recentWindow - 1,-1).includes(first.prompt.id));
  assert.deepEqual(first.used.medium,saved.medium);
  assert.deepEqual(Object.keys(first.used.imported),['hard']);
  assert.deepEqual(drawPractice(first.used,'hard',()=>0).used.hard,
    ['mtech-hard-0','mtech-hard-1','mtech-hard-2','mtech-hard-3','mtech-hard-4']);
  assert.equal(rememberPracticeRecords(first.used, easy), first.used);
});

test('导入完整题池后仍有跨轮间隔，重复导入不会重置当前轮或改动早期数组存档', () => {
  const rows = [];
  let used = [];
  for (let i=0;i<size;i++) {
    const pick=nextPrompt('race',1,used,'easy',()=>0); used=pick.used;
    rows.push({mode:'solo', difficulty:'easy', title:pick.prompt.title, endedAt:i});
  }
  const old = ['mtech-easy-0','mtech-easy-1','mtech-easy-2'];
  const next=drawPractice(rememberPracticeRecords(old, rows),'easy',()=>0);
  assert.equal(next.used.easy.length,size + 1);
  assert.deepEqual(old,['mtech-easy-0','mtech-easy-1','mtech-easy-2']);
  assert.deepEqual(next.used.easy.slice(-4,-1),old);
  assert(!next.used.easy.slice(-recentWindow - 1,-1).includes(next.prompt.id));
  assert.equal(rememberPracticeRecords(next.used, rows),next.used);
  assert.deepEqual(drawPractice(next.used,'easy',()=>0).used.easy.slice(0,-1),next.used.easy);
});

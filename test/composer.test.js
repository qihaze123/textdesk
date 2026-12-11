import test from 'node:test';
import assert from 'node:assert/strict';
import { Composer, xiaohe } from '../public/composer.js';
import words from '../public/input-words.js';
import { readingHint } from '../public/reading-hint.js';
import { judgeXiaoheKeys, XiaoheKeys } from '../public/xiaohe-keys.js';
import { nextPrompt } from '../public/prompts.js';
import { difficultyNames } from '../public/session-labels.js';

test('192 套题的每个汉字都可选，所有小鹤常规音节都是两键', () => {
  const dict = new Set();
  for (const [sound, options] of words) {
    assert(sound.split(' ').every((syllable) => /^[a-z]{2}$/.test(xiaohe(syllable))));
    for (const word of options.split(' ')) {
      assert.equal([...word].length, sound.split(' ').length);
      if ([...word].length === 1) dict.add(word);
    }
  }
  let prompts = 0;
  for (const difficulty of Object.keys(difficultyNames)) for (const mode of ['race', 'relay']) {
    let used = [];
    for (let i = 0; i < 24; i++) {
      const next = nextPrompt(mode, 8, used, difficulty, () => 0);
      used = next.used;
      for (const char of (next.prompt.lines ?? [next.prompt.text]).join('')) {
        if (/\p{Script=Han}/u.test(char)) assert(dict.has(char), char);
      }
      prompts++;
    }
  }
  assert.equal(prompts, 192);
});

test('小鹤 kdui 的组字、退格、取消和选择分别处理，选择前没有正式提交', () => {
  const input = new Composer('xiaohe');
  for (const c of 'kdui') assert.equal(input.key(c), '');
  assert.equal(input.draft, "kd'ui");
  assert.equal(input.choices[0], '开始');
  input.key('Backspace'); assert.equal(input.draft, "kd'u");
  input.key('i'); assert.equal(input.key(' '), '开始'); assert.equal(input.code, '');
  input.edit('gszo'); assert.equal(input.key('1'), '工作');
  input.edit('kdui'); input.key('Escape'); assert.equal(input.code, '');
  input.edit('http'); assert.equal(input.key('Enter'), 'http');
  for (const c of 'AES') input.key(c);
  assert.equal(input.key('Enter'), 'AES');
  assert.equal(input.key('文'), null);
  input.edit('jv'); assert(input.choices.includes('据'));
  input.edit('ad'); const zeroInitial = input.choices;
  input.edit('ai'); assert(zeroInitial.length); assert.deepEqual(input.choices, zeroInitial);
});

test('小鹤键位逐字匹配，重打、词内读音、跳过英文与独立数字', () => {
  const text = '开始，DNS 2 音乐。';
  const input = new XiaoheKeys();
  const judge = (position, keys, onMistake) => judgeXiaoheKeys(text, position, keys, onMistake, true);
  assert.equal(input.key('k', text, 0, true), '');
  assert.equal(input.draft, 'k');
  assert.equal(input.key('Backspace', text, 0, true), '');
  assert.equal(input.draft, '');
  input.key('k', text, 0, true);
  assert.equal(input.key('d', text, 0, true), 'kd');
  assert.equal(input.draft, '');
  assert.equal(judge(0, 'kd').position, 1);
  assert.equal(judge(0, '开').accepted, 0);
  assert.equal(judge(0, 'kdui').accepted, 0);
  assert.equal(judge(1, 'ui').position, 2);
  const number = judge(2, input.key('2', text, 2, true));
  assert.equal(number.position, 8);
  const music = judge(number.position, 'yb');
  assert.equal(music.position, 10);
  const missed = [];
  assert.deepEqual(judge(music.position, 'le', (glyphs, index) => missed.push(glyphs[index])),
    {position:10, mistake:true, errors:1, accepted:0});
  assert.deepEqual(missed, ['乐']);
  assert.equal(judge(music.position, 'yt').position, 12);
  assert(judgeXiaoheKeys('安全', 0, 'AJ').accepted);
});

test('全拼与小鹤的候选按固定词频排列，可翻页，连续输入可逐词选出', () => {
  for (const [mode, code, second] of [['pinyin', 'kaishigongzuo', 'gongzuo'], ['xiaohe', 'kduigszo', 'gszo']]) {
    const input = new Composer(mode);
    input.edit(code);
    assert.equal(input.key(' '), '开始');
    assert.equal(input.code, second);
    assert.equal(input.key(' '), '工作');
  }
  const input = new Composer('pinyin');
  input.edit("kai'shi"); assert.deepEqual(input.choices, ['开始']);
  input.edit('shi'); const first = input.choices; assert(input.pages > 1);
  input.key('='); assert.equal(input.page, 1); assert(!first.includes(input.choices[0]));
  input.key('-'); assert.deepEqual(input.choices, first);
  input.edit('lv'); assert(input.options.includes('率'));
  input.edit('chongfu'); assert(input.choices.includes('重复'));
  input.edit('zzzzz'); assert.equal(input.key(' '), ''); assert.equal(input.code, 'zzzzz');
});

test('百科题中的多音词及常用语法组合能用全拼和小鹤选出', () => {
  const terms = [['音乐', 'yin yue'], ['乐器', 'yue qi'], ['弹奏', 'tan zou'], ['长笛', 'chang di'],
    ['到了', 'dao le'], ['都会', 'dou hui'], ['都会', 'du hui'], ['星宿', 'xing xiu']];
  for (const mode of ['pinyin', 'xiaohe']) {
    const composer = new Composer(mode);
    for (const [word, reading] of terms) {
      const code = reading.split(' ').map((sound) => mode === 'pinyin' ? sound : xiaohe(sound)).join('');
      composer.edit(code);
      assert(composer.options.includes(word), mode + '/' + word + '/' + code);
    }
  }
});

test('单练提示跟随字符位置、跳过标点并区分词音，所示的两种键位都能选出该字', () => {
  for (const [text, offset, word, char, spelling, keys] of [
    ['𠮷，音乐。', 3, '音乐', '乐', 'yue', 'yt'], ['读过，龟兹。', 2, '龟兹', '龟', 'qiu', 'qq'],
    ['弹奏', 0, '弹奏', '弹', 'tan', 'tj'], ['娱乐', 1, '娱乐', '乐', 'le', 'le']
  ]) {
    const hint = readingHint(text, offset);
    assert.equal(hint.title, '当前字「' + char + '」');
    assert.deepEqual(hint.lines.slice(0,2), ['词语「' + word + '」', '全拼 ' + spelling + '　小鹤 ' + keys]);
    for (const [mode, code] of [['pinyin', spelling], ['xiaohe', keys]]) {
      const input = new Composer(mode);
      input.edit(code);
      assert(input.options.includes(char));
    }
  }
  assert(readingHint('音乐', 1).lines.includes('单字另读'));
  assert.match(readingHint('𠀀', 0).lines[0], /未收录/);
  assert.match(readingHint('，A', 0).lines[0], /直接输入/);
  assert.match(readingHint('音。', 1).lines[0], /打完/);
});

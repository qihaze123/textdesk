import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { technicalPrompts } from '../public/long-prompts.js';
import { supplementalPrompts } from './catalog/legacy-long-prompts.js';
import { materials, workflows } from './catalog/legacy-materials.js';

// Build offline from the game texts. Players only need the resulting index.
const counts = new Map();
const count = (word) => counts.set(word, (counts.get(word) ?? 0) + 1);
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
function countTexts(entries) {
  for (const [,body] of entries) {
    for (const line of typeof body === 'string' ? [body] : body) {
      for (const char of line) if (/^\p{Script=Han}$/u.test(char)) count(char);
      for (const { segment } of segmenter.segment(line)) {
        if (/^\p{Script=Han}{2,8}$/u.test(segment)) count(segment);
      }
    }
  }
}
countTexts(materials);
countTexts(workflows);
// Existing drafts and mistake excerpts still need their original readings.
for (const catalog of [supplementalPrompts, technicalPrompts]) {
  for (const {race, relay} of Object.values(catalog)) {
    countTexts(race);
    countTexts(relay);
  }
}
// Primary and alternative readings used in the material. Keep alternatives available
// for single-character selection, irrespective of the current prompt or its position.
const extra = {
  行: ['hang','xing'], 重: ['chong','zhong'], 长: ['chang','zhang'], 处: ['chu'],
  着: ['zhe','zhao','zhuo'], 得: ['de','dei'], 地: ['di','de'], 还: ['huan','hai'],
  调: ['diao','tiao'], 解: ['jie','xie'], 角: ['jiao','jue'], 数: ['shu','shuo'],
  差: ['cha','chai','ci'], 会: ['hui','kuai'], 乐: ['le','yue'], 了: ['le','liao'],
  便: ['bian','pian'], 只: ['zhi'], 传: ['chuan','zhuan'], 单: ['dan','shan','chan'],
  打: ['da'], 觉: ['jue','jiao'], 系: ['xi','ji'], 中: ['zhong'], 为: ['wei'],
  露: ['lu','lou'], 薄: ['bao','bo'], 背: ['bei'], 空: ['kong'], 卡: ['ka','qia'],
  朝: ['chao','zhao'], 强: ['qiang','jiang'], 落: ['luo','la','lao'], 藏: ['cang','zang'],
  血: ['xue','xie'], 转: ['zhuan'], 率: ['lv','shuai'], 给: ['gei','ji'], 似: ['si','shi'],
  结: ['jie'], 哪: ['na','nei'], 吗: ['ma'], 什: ['shen','shi'], 省: ['sheng','xing'], 秘: ['mi','bi']
};
const phraseReadings = {
  重新:'chong xin', 重复:'chong fu', 重启:'chong qi', 重做:'chong zuo', 重试:'chong shi',
  重叠:'chong die', 重现:'chong xian', 重来:'chong lai', 重开:'chong kai',
  行列:'hang lie', 行业:'hang ye', 一行:'yi hang', 银行:'yin hang', 行号:'hang hao',
  组长:'zu zhang', 队长:'dui zhang', 馆长:'guan zhang', 校长:'xiao zhang',
  调整:'tiao zheng', 调换:'diao huan', 协调:'xie tiao', 调度:'diao du',
  了解:'liao jie', 着急:'zhao ji', 着手:'zhuo shou', 差异:'cha yi', 出差:'chu chai',
  还原:'huan yuan', 归还:'gui huan', 速度:'su du', 效率:'xiao lv', 速率:'su lv'
};

const wordReadings = new Map();
for (const line of readFileSync(new URL('./catalog/word-readings.txt', import.meta.url), 'utf8').split(/\r?\n/)) {
  if (!line || line.startsWith('#')) continue;
  const [word, ...alternatives] = line.split('|');
  if (!counts.has(word)) continue;
  wordReadings.set(word, alternatives);
  for (const sound of alternatives) {
    const syllables = sound.split(' ');
    if (syllables.length !== [...word].length) throw new Error('词音的字数不符：' + word);
    [...word].forEach((char, i) => { (extra[char] ??= []).push(syllables[i]); });
  }
}

const words = [...counts.keys()];
const latin = execFileSync(process.env.UCONV || 'uconv', ['-x', 'Han-Latin'], {
  input: words.join('\n'), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024
}).split('\n');
function pinyin(text) {
  // Preserve ü as v when removing tone marks (女 = nv, not nu).
  return text.toLowerCase().normalize('NFD').replace(/u\u0308/g, 'v').replace(/\p{M}/gu, '').trim();
}
const readings = new Map();
const primary = new Map(words.map((word, i) => [word, pinyin(latin[i])]));
function syllables(word) {
  if (phraseReadings[word]) return phraseReadings[word];
  const spelling = primary.get(word).replace(/[^a-z]/g, '');
  const chars = [...word];
  function split(index, rest) {
    if (index === chars.length) return rest ? null : [];
    const char = chars[index];
    for (const sound of [primary.get(char), ...(extra[char] ?? [])]) {
      if (!sound || !rest.startsWith(sound)) continue;
      const tail = split(index + 1, rest.slice(sound.length));
      if (tail) return [sound, ...tail];
    }
    return null;
  }
  const result = split(0, spelling);
  return result?.join(' ');
}
const unresolved = [];
words.forEach((word) => {
  const usual = wordReadings.get(word) ?? [syllables(word)];
  if (!usual[0]) {
    unresolved.push(word + ' / ' + primary.get(word));
    return;
  }
  for (const spelling of new Set([...usual, ...(extra[word] ?? [])])) {
    if (!/^[a-z]+(?: [a-z]+)*$/.test(spelling) || spelling.split(' ').length !== [...word].length) {
      throw new Error('需要核对读音 ' + word + ' / ' + spelling);
    }
    if (!readings.has(spelling)) readings.set(spelling, []);
    readings.get(spelling).push(word);
  }
});
if (unresolved.length) throw new Error('需要核对词语或多音字：\n' + unresolved.join('\n'));
const rows = [...readings].sort(([a], [b]) => a < b ? -1 : 1).map(([spelling, group]) => {
  group.sort((a, b) => counts.get(b) - counts.get(a) || (a < b ? -1 : 1));
  return '  ' + JSON.stringify([spelling, group.join(' ')]);
});
writeFileSync(new URL('../public/input-words.js', import.meta.url),
  '// Generated by scripts/build-input.js. Corpus and CC-CEDICT reading credits: material-sources.txt.\nexport default [\n' + rows.join(',\n') + '\n];\n');
console.log(counts.size + ' 个本地候选字词，' + rows.length + ' 组读音。');

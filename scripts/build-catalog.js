import { readFileSync, writeFileSync } from 'node:fs';
import { correctCount } from '../public/rules.js';
import { difficultyNames } from '../public/session-labels.js';

const levels = {
  easy: { range: [12, 18], aim: [12, 16] },
  medium: { range: [20, 30], aim: [22, 27] },
  hard: { range: [35, 55], aim: [37, 49] },
  devil: { range: [60, 90], aim: [67, 85] }
};

// These passages follow each story's four authored turning points. Choose one
// perspective per beat and use the concrete object or place from that story.
const followups = [
  ['说起{物}，有人提到初次见它的那天', '那件{物}原本还有一个用途', '案头还有{物}来历的另一份记录', '谈到{物}来由时，几个人记得不太一样'],
  ['{物}留下的细处被邻座的人看见了', '关于{物}，还可以问问边上那位同事', '看见{物}的人补上了一个不起眼的细节', '初见{物}时的光线至今还有人记得'],
  ['同伴将{物}和边上的东西分开摆好', '观察{物}时有人特地换到另一边', '解说{物}的同事把它移回了原位', '有人指着{物}指出了变化的地方'],
  ['核对{物}的人先摊开了原记录', '记录{物}去向的纸还有一张旧的', '几个人把{物}的变化记在页边', '照片中的{物}可以从两处细节来比对'],
  ['后来翻出写着{物}的那份旧说明', '复查{物}的日期后终于能排出顺序', '复核以后{物}的原样终于能说清楚', '与{物}有关的说法都有了大致出处'],
  ['有人沿着{物}的位置又走了一遍', '几位同事用{物}重新演了一遍', '琢磨{物}的人把它换个角度再看', '辨认{物}时各组指出的细节并不一样'],
  ['另一组把{物}的来路说给大家听', '交接{物}之前同事重新读了说明', '新人问起了{物}旁那处特别的标记', '熟悉{物}的人在旁示范给大家看'],
  ['这次没人把{物}当作平常的杂物', '与{物}有关的提醒已记到新便条上', '照片里的{物}成了日后查找的线索', '从前不熟悉{物}的人也知道了用途'],
  ['{物}的外形被画在复核记录的旁边', '写到{物}的称呼时大家重新核了一遍', '下一班读过了关于{物}的新注记', '整理完{物}的记录之后他们收好纸笔'],
  ['临行前确认过{物}留下的位置', '留下的人绕到{物}的侧边看了看', '新人一到就留意到了{物}旁的变化', '负责收尾的人给{物}留了一行备注'],
  ['日后查找{物}时人们仍会用这些线索', '后来{物}的去向被补到图上', '再次见到{物}时人们记得先核实', '从那天起{物}的来处会先被核对'],
  ['事后只剩一条与{物}有关的补记', '存下的{物}记事只剩一页纸', '{物}总算在本子上有了明确的位置', '说完{物}周围的事大家才收拾东西']
];

// Distinct kinds of detail keep the stages readable at longer lengths.
const fragments = [
  ['{物}周围最先引人注意的是{证}', '到{地}以后她让同伴先读{记}', '记过{证}的位置才有办法交代{物}',
    '从{地}出来的人说他先注意到{证}', '旁边还可以对照{记}里注明的{物}', '当时{证}就放在写有{物}的描述旁'],
  ['涉及{证}的说法先与{记}分别核对', '有人需要再到{地}寻找{证}', '关于{物}的时间线先从{记}查起',
    '有人绕过{物}原来的位置再去细看{证}', '再试一次以前先确认{地}与{记}相符', '把{证}摆开以后才看清{物}的问题'],
  ['两个人把{记}拿到{地}补做对照', '那页{记}说明了{物}为什么挪动', '查清{证}和{物}的关系以后才整理表格',
    '避开{地}附近的干扰再重新查看{证}', '从{物}的旧说明也能看出{证}的用途', '他们把{证}附近的变化补到{记}里'],
  ['收尾前还要确认{记}里能查到{物}', '这样下次到{地}的人也有{证}可比', '把{物}的改变和{记}放在一起作说明',
    '留下{证}的同时没有删去{物}的旧注', '这份{记}还交代了{证}从哪一步得到', '清点了{物}以后他们把{证}复位'],
  ['辨认{证}的时候留心{地}正在发生什么', '能否从{物}推到{记}要另问经手的人',
    '看看{地}是什么样子就明白何时该重读{记}', '当事人指出{证}一直和{物}放在同一边',
    '关于{证}的回忆后来补记在{记}后面', '他们想先看{物}再去核对{地}的位置'],
  ['拿{物}作比较时还得查一下{证}的来处', '位置不同会让{证}和{记}看起来有出入',
    '内容不清楚时不妨回到{地}重新查看{物}', '同伴建议先找出{记}再去和{证}核对',
    '没有见过{物}的人也能照着{记}做一遍', '看着{证}讨论比较容易说清{地}的变化'],
  ['同组的人用{证}解释他眼里{物}的样子', '还有疑问的话可以把{记}带到{地}再读',
    '交接{物}的同时也要说清{证}该用在哪一步', '如果成因未明就把{证}另记在{记}旁边',
    '负责收尾的人请各组先把{物}和{证}放齐', '下周要用这份{记}的人可以先去看{地}'],
  ['写在{记}里的选择还可以用{证}复查', '不先检查{地}就难以说明{证}为什么变了',
    '照着{物}及周围的位置重走一遍才去读{记}', '两种说法都留下时用{证}标清{地}的差别',
    '他们依照{记}确认了后来{物}的使用方式', '复盘以{证}为准并且把不确定的地方留给{记}']
];

function seedFrom(title) {
  let seed = 0;
  for (const letter of title) seed = (31 * seed + letter.codePointAt(0)) >>> 0;
  return seed;
}

function makeRandom(seed) {
  return (size) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * size);
  };
}

const shortDetails = ['并问清缘由', '也记住了时间', '并把地点记下', '又问过值班的人', '把原话留在纸上',
  '只写下当时看到的样子', '没有把两种说法混在一起', '回到原处又看了一遍'];
const shortObjectDetails = ['还要对照{证}', '又取来{记}', '又往{地}看了一次', '后来还查了{记}',
  '说完又收好{证}', '这也写进了{记}', '记录最后指向{地}', '再让新人去认{物}'];
const objectDetails = [
  '核对{物}的人又去{地}找当时留下的{证}',
  '负责{证}的同伴在{记}上注明了{物}的变化',
  '关于{物}的说明先请见过{证}的人过目',
  '讨论了{物}的经过以后大家到{地}核对{记}',
  '培训时把{记}和{物}摆在一起教新人怎么用',
  '说到{地}的时候还需要提起与{物}有关的{证}',
  '已经收回的{证}以后可与{记}里描述的样子对比',
  '新的{记}只调整了{物}一项而{证}仍按原来的办法保存'
];

function relayLine(base, level, choose, index, tailored, brief, banks, used) {
  const { range: [min, max], aim: [low, high] } = levels[level];
  const goal = level === 'devil' ? low + choose(5) : min;
  const parts = [base];
  let length = correctCount(base);
  if (length > max) throw Error('接力原句太长：' + base);
  const primary = level === 'easy' ? shortDetails : level === 'medium' ? brief :
    [...banks[index % 4], ...tailored, ...banks[4 + (index + choose(4)) % 4]];
  const all = [...new Set([...primary, ...brief, ...banks.flat(), ...tailored, ...shortDetails])];
  while (length < goal) {
    const fits = (text) => !parts.includes(text) && correctCount(text) <= Math.min(max, high + 2) - length;
    const options = primary.filter((text) => !used.has(text) && fits(text));
    const wider = options.length ? options : all.filter((text) => !used.has(text) && fits(text));
    const rest = wider.length || length >= min ? wider : all.filter(fits);
    if (!rest.length) break;
    const target = Math.max(goal - length, 13);
    const close = [...rest].sort((a, b) => Math.abs(correctCount(a) - target) - Math.abs(correctCount(b) - target));
    const clause = close[choose(Math.min(4, close.length))];
    parts.push(clause);
    used.add(clause);
    length += correctCount(clause);
  }
  if (length < min) throw Error('接力句太短：' + parts.join('，'));
  return parts.join('，') + '。';
}

const themeFile = new URL('./catalog/relay-details.txt', import.meta.url);
const detailFields = new Map(readFileSync(themeFile, 'utf8').trim().split(/\r?\n/).map((line) => {
  const [object, evidence, location, note] = line.split('|');
  if (!object || !evidence || !location || !note) throw Error('缺少接力素材的细节：' + object);
  return [object, { 物: object, 证: evidence, 地: location, 记: note }];
}));

function relayStory([title, object, ...core], level) {
  const [min, max] = levels[level].range;
  if (core.length !== 4 && core.length !== 16) throw Error('接力素材需要四个情节或十六段完整场景：' + title);
  const choose = makeRandom(seedFrom(title));
  const used = new Set();
  const fields = detailFields.get(object);
  if (!fields) throw Error('接力题缺少主题细节：' + title);
  const phrase = (line) => line.replace(/\{([物证地记])\}/g, (_, field) => fields[field]);
  const brief = shortObjectDetails.map(phrase);
  const tailored = [...objectDetails.map(phrase), ...brief];
  const banks = fragments.map((options) => options.map(phrase));
  const details = followups.map((options) => {
    const expanded = options.map(phrase);
    const fitting = expanded.filter((line) => correctCount(line) <= max &&
      (level !== 'easy' || correctCount(line) >= min));
    return (fitting.length ? fitting : expanded)[choose((fitting.length ? fitting : expanded).length)];
  });
  const scenes = core.length === 16 ? core : [...core, ...details];
  return [title, scenes.map((part, i) => relayLine(part, level, choose, i, tailored, brief, banks, used))];
}

const catalog = {};
for (const level of Object.keys(difficultyNames)) {
  catalog[level] = {};
  for (const mode of ['race', 'relay']) {
    const file = new URL('./catalog/' + mode + '-' + level + '.txt', import.meta.url);
    const entries = readFileSync(file, 'utf8').trim().split(/\r?\n/).map((line) => line.split('|'));
    catalog[level][mode] = mode === 'race' ? entries : entries.map((row) => relayStory(row, level));
  }
}

const sceneFile = new URL('./catalog/relay-easy-scenes.txt', import.meta.url);
for (const block of readFileSync(sceneFile, 'utf8').trim().split(/\r?\n\s*\r?\n/)) {
  const [title, ...lines] = block.split(/\r?\n/);
  if (lines.length !== 16 || lines.some((text) => correctCount(text) < 12 || correctCount(text) > 18)) {
    throw Error('原创接力需要十六棒，每棒十二至十八字：' + title);
  }
  catalog.easy.relay.push([title, lines]);
}

// Legacy texts supply the dictionary for saved practice and archived mistakes.
const readingFile = new URL('./catalog/readings.jsonl', import.meta.url);
const credits = new Map();
const contentsByTitle = [];
for (const line of readFileSync(readingFile, 'utf8').trim().split(/\r?\n/)) {
  const { level, mode, title, body, sources } = JSON.parse(line);
  const relay = mode === 'relay';
  if (!catalog[level]?.[mode] || !title || !Array.isArray(sources) || sources.length !== (relay ? 4 : 1) ||
      (relay ? !Array.isArray(body) || body.length !== 16 || body.some((s) => typeof s !== 'string' || !s) : typeof body !== 'string' || !body)) {
    throw Error('百科选段缺少正文或来源：' + title);
  }
  for (const [article, revision] of sources) {
    if (!article || !Number.isSafeInteger(revision) || revision <= 0 ||
        (credits.has(revision) && credits.get(revision) !== article)) throw Error('来源修订有误：' + title);
    credits.set(revision, article);
  }
  catalog[level][mode].push([title, body, sources]);
  contentsByTitle.push(title + '　' + sources.map(([article, id]) => article + ' (' + id + ')').join('、'));
}

const lines = ['// Generated by npm run catalog:build. Source: scripts/catalog/.',
  '// Encyclopedia excerpts: Chinese Wikipedia contributors, CC BY-SA 4.0. See material-sources.txt for revisions and changes.',
  'export const supplementalPrompts = {'];
for (const [level, modes] of Object.entries(catalog)) {
  lines.push('  ' + level + ': {');
  for (const [mode, prompts] of Object.entries(modes)) {
    lines.push('    ' + mode + ': [', ...prompts.map((entry) => '      ' + JSON.stringify(entry) + ','), '    ],');
  }
  lines.push('  },');
}
lines.push('};', '');

function readTechnicalPool(mode, level) {
  const file = new URL('./catalog/technical/' + mode + '-' + level + '.txt', import.meta.url);
  const source = readFileSync(file, 'utf8').trim().replace(/\r\n/g, '\n');
  const relay = mode === 'relay';
  const rows = relay ? source.split(/\n\s*\n/) : source.split('\n');
  if (rows.length !== 24) throw Error(mode + '-' + level + ' 应有 24 套题，实际为 ' + rows.length);
  return rows.map((row) => {
    const [title, ...parts] = row.split(relay ? '\n' : '|');
    if (!title || parts.length !== (relay ? 16 : 1) || parts.some((part) => !part.trim())) {
      throw Error('技术题面不完整：' + title);
    }
    return [title, relay ? parts : parts[0]];
  });
}

const technical = Object.fromEntries(Object.keys(difficultyNames).map((level) =>
  [level, {race:readTechnicalPool('race', level), relay:readTechnicalPool('relay', level)}]));
const guide = [
  '中文维基百科选段 · 材料来源', '',
  '原文及贡献者见各条目固定修订及其历史页。下列百科节选按 CC BY-SA 4.0 提供。',
  '许可：https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hans',
  '本项目作了简体转换、选段、标点整理、外文注记摘除和接力分段。游戏中的「本题来源」列出对应条目。',
  '内置输入法的部分词音由 CC-CEDICT 贡献者提供，MDBG 发布，原 CEDICT 作者 Paul Andrew Denisowski。',
  '词音使用相同许可，摘取题内字词、去除声调、用 v 表示 ü：https://www.mdbg.net/chinese/dictionary?page=cc-cedict',
  '', ...[...credits].sort(([a], [b]) => a - b).map(([id, title]) =>
    title + '  https://zh.wikipedia.org/wiki/Special:PermanentLink/' + id), '',
  '按游戏题名查找（接力每四段取自一篇条目，按出场顺序排列）', ...contentsByTitle, ''
];
const technicalSource = '// Generated by npm run catalog:build. Source: scripts/catalog/technical/.\n' +
  'export const technicalPrompts = ' + JSON.stringify(technical, null, 2) + ';\n';
for (const [file, source] of [
  ['../public/long-prompts.js', technicalSource],
  ['./catalog/legacy-long-prompts.js', lines.join('\n')],
  ['../public/material-sources.txt', guide.join('\n')]
]) {
  const output = new URL(file, import.meta.url);
  if (process.argv.includes('--check')) {
    if (readFileSync(output, 'utf8') !== source) throw Error('题库输出需要重新生成：npm run catalog:build');
  } else writeFileSync(output, source);
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Room } from '../room.js';
import { decorateRanking, selectComment } from '../public/awards.js';
import { Practice } from '../public/practice.js';
import { makeBackup, parseBackup, personalRecord, recordDetail } from '../public/history.js';
import { reportLines } from '../terminal/screen.js';
import { drawPrompt, nextPrompt } from '../public/prompts.js';
import { chars, correctCount, judgeBuffer, playerTiming } from '../public/rules.js';

const bands = [
  ['easy', [40, 60], [10, 18]],
  ['medium', [90, 120], [20, 30]],
  ['hard', [160, 220], [35, 55]],
  ['devil', [260, 360], [60, 90]]
];

function playing(t, number, mode = 'race', difficulty = 'devil') {
  const { room, member: host } = Room.create('abcde12345', { mode, difficulty }, () => {});
  const members = [host, ...Array.from({ length: number - 1 }, (_, i) => room.add('成员' + i, false))];
  const close = members.map((member) => room.connect(member, () => {}));
  t.after(() => { close.forEach((stop) => stop()); clearTimeout(room.timer); });
  function start(now = Date.now()) {
    members.forEach((member) => room.command(member, { type: 'ready', value: true }, now));
    room.command(host, { type: 'start' }, now);
    return room.data.round;
  }
  return { room, members, host, start };
}

test('四档每套正文都落在各自区间，接力 2 至 8 人每人两段', () => {
  for (const [level, raceRange, relayRange] of bands) {
    for (const [mode, [min, max]] of [['race', raceRange], ['relay', relayRange]]) {
      let used = [];
      const poolSize = 24;
      const all = new Set();
      for (let i = 0; i < poolSize; i++) {
        const { prompt, used: next } = nextPrompt(mode, 8, used, level, () => 0);
        assert(!all.has(prompt.title));
        all.add(prompt.title);
        used = next;
        for (const text of prompt.lines ?? [prompt.text]) {
          const n = correctCount(text);
          assert(n >= min && n <= max, level + ' ' + prompt.title + ' ' + n);
        }
        if (mode === 'relay') {
          assert.equal(prompt.lines.length, 16);
          const two = nextPrompt('relay', 2, used.slice(0,-1), level, () => 0).prompt;
          assert.equal(two.lines.length, 4);
          assert.equal(two.title, prompt.title);
        }
      }
      assert.notEqual(nextPrompt(mode, 8, used, level, () => .999).prompt.title, [...all].at(-1));
    }
  }
  const simple = drawPrompt(undefined, 'race', 2);
  const hard = drawPrompt(simple.rotation, 'race', 2, 'hard');
  assert.deepEqual(hard.rotation.race, simple.rotation.race);
  assert.equal(hard.rotation['race:hard'].length, 1);
});

test('房主选档、重连和再开保留难度，魔鬼长文分段提交可以打到最后一字', (t) => {
  const { room, members, host, start } = playing(t, 2, 'race', 'easy');
  const [owner, peer] = members;
  assert.equal(room.snapshot(peer).difficulty, 'easy');
  assert.throws(() => room.command(peer, { type: 'difficulty', difficulty: 'hard' }), /只有主持人/);
  room.command(host, { type: 'difficulty', difficulty: 'devil' });
  const round = start();
  assert.equal(room.snapshot(peer).round.difficulty, 'devil');
  let longer, seen = [];
  do {
    const selection = nextPrompt('race', 2, seen, 'devil', () => 0);
    longer = selection.prompt;
    seen = selection.used;
  } while (chars(longer.text).length <= 360 && seen.length < 24);
  round.prompt = longer;
  const target = longer.text;
  assert(chars(target).length > 360);
  const at = round.startAt + 50;
  let position = 0, prefix = '';
  const text = chars(target);
  for (const [i, part] of [text.slice(0, 200), text.slice(200,-2), text.slice(-2)].entries()) {
    const judged = judgeBuffer(target, position, prefix, prefix + part.join(''), true);
    room.command(owner, { type:'submit', round:round.id, base:position, edit:i+1, text:judged.text, retry:true }, at+i);
    position = judged.position;
    prefix = judged.prefix;
  }
  assert.equal(round.records[owner.id].position, text.length);
  assert(round.records[owner.id].doneAt);
  room.command(owner, { type:'end-round', round:round.id }, at + 9);
  const result = JSON.parse(JSON.stringify(room.data));
  const restored = new Room(result, () => {}, true);
  t.after(() => clearTimeout(restored.timer));
  assert.deepEqual(restored.snapshot(peer).round.result, round.result);
  room.command(owner, { type:'rematch' }, at + 15);
  assert.equal(room.snapshot(peer).difficulty, 'devil');
});

test('八人魔鬼接力完整经过 16 棒，人人只有一个主奖，最慢和稳定表现可叠加', (t) => {
  const { room, members, start } = playing(t, 8, 'relay');
  const round = start();
  assert.equal(round.turns.length,16);
  for (let turn=0; turn<16; turn++) {
    room.command(members[turn%8], {type:'submit', round:round.id, turn, edit:1, base:0, retry:true, text:round.prompt.lines[turn]}, round.startAt+turn*10000+1);
  }
  assert.equal(room.data.phase,'results');
  assert.deepEqual(round.result.ranking.map(row=>row.mainAward.label), ['闪电手','追风手','火花手','稳场王','慢热选手','磨字大师','耐力王','终点守门员']);
  assert.equal(new Set(round.result.ranking.map(row=>row.mainAward.id)).size, 8);
  assert.equal(round.result.awards.filter(a=>a.kind==='clean').length,8);
  assert(round.result.awards.some(a=>a.kind==='turtle'));
  assert(round.result.awards.some(a=>a.kind==='steady'));
  assert(round.result.ranking.every(row=>row.comment?.length>0));
});

test('超时、跳棒、提前结束和蜗牛等附加奖按实际表现区分', () => {
  const entries = [
    {id:'a',place:1,full:true,finishedAt:299,order:1,errors:4,ms:299,value:40,count:20,total:20},
    {id:'b',full:false,errors:0,progress:0,total:20,turns:[{status:'skipped'},{status:'unfinished'}]},
    {id:'c',full:false,errors:0,progress:18,total:20,turns:[{ status:'done' },{status:'unfinished'}]},
    {id:'d',full:false,errors:0,progress:12,total:20,turns:[{status:'skipped'},{status:'done'}]}
  ];
  const awards=decorateRanking(entries,{startAt:0,endAt:300,finishReason:'timeout',mode:'race'},()=>0);
  assert.deepEqual(entries.map(row=>[row.status,row.mainAward.label]), [
    ['completed','闪电手'],['timeout','起点钉子户奖'],['timeout','门缝卡壳奖'],['skipped','接棒绕行奖']
  ]);
  for (const kind of ['snail','detour','camp','almost']) assert(awards.some(award=>award.kind===kind));
  const ended={id:'end',full:false,count:0,total:20,errors:0};
  decorateRanking([ended],{startAt:0,endAt:300,finishReason:'host',mode:'race'},()=>0);
  assert.equal(ended.mainAward.label,'未完待续奖');
  assert.equal(ended.status,'stopped');
});

test('接力最后一席可以拿最快主奖，等前一棒的时间不会触发慢速奖或首交评语', (t) => {
  const {room,members,start} = playing(t,2,'relay','easy');
  const round = start();
  for (const [turn, offset] of [410_000,415_000,825_000,830_000].entries()) {
    room.command(members[turn%2], {type:'submit',round:round.id,turn,base:0,edit:1,text:round.prompt.lines[turn]},round.startAt+offset);
  }
  const {ranking,awards} = round.result;
  assert.equal(ranking[0].id,members[1].id);
  assert.equal(ranking[0].ms,10_000);
  for (const kind of ['turtle','snail']) assert.deepEqual(awards.filter((a) => a.kind===kind).map((a) => a.id), [members[0].id]);
  assert.match(awards.find((a) => a.kind==='turtle').reason,/字\/分/);
  assert.match(selectComment(ranking[0],()=>0),/接力棒/);
  const mine=personalRecord(room.snapshot(members[1]));
  assert(mine.awards.includes('闪电手') && !mine.awards.includes('乌龟奖') && !mine.awards.includes('蜗牛奖'));
});

test('接力按显示字速判断并列慢速，蜗牛按个人分到的字数计算参考时限', () => {
  const row = (id,place,value,ms,total) => ({id,place,full:true,value,ms,total,count:total,errors:0,finishedAt:899_999,
    turns:[{status:'done',value},{status:'done',value}]});
  const a=row('甲',1,60,100_000,160),b=row('乙',2,20.02,152_999,40),c=row('丙',3,20.01,153_000,40);
  const round={mode:'relay',startAt:0,endAt:1_080_000};
  const awards = decorateRanking([a,b,c],round,()=>0);
  assert.deepEqual(awards.filter((a) => a.kind==='turtle').map((a) => a.id), ['乙','丙']);
  assert(awards.filter((a) => a.kind==='turtle').every((a) => a.reason.includes('并列')));
  assert.deepEqual(awards.filter((a) => a.kind==='snail').map((a) => a.id),['丙']);
  assert(!decorateRanking([b,c],round,()=>0).some((a) => a.kind==='turtle'));
  assert(!decorateRanking([a],round,()=>0).some((a) => a.kind==='turtle'));
});

test('半棒计入个人字速和用时，跳过与未轮到的棒分开，备份和旧分棒明细可回看', (t) => {
  const {room,members,host,start} = playing(t,3,'relay','easy');
  const round=start();
  room.command(host,{type:'submit',round:round.id,turn:0,edit:1,base:0,text:round.prompt.lines[0].slice(0,4)},round.startAt+2000);
  room.command(host,{type:'skip',round:round.id,turn:0},round.startAt+4000);
  room.command(members[1],{type:'submit',round:round.id,turn:1,edit:1,base:0,text:round.prompt.lines[1].slice(0,4)},round.startAt+8000);
  room.command(host,{type:'end-round',round:round.id},round.startAt+14_000);
  const check=(member,ms,rate) => {
    const state=room.snapshot(member), raw=state.round.result.ranking.find((r) => r.id===member.id);
    const stats=playerTiming(raw), receipt=personalRecord(state);
    assert.equal(stats.ms,ms);
    assert.deepEqual([raw.ms,raw.count,raw.value],[stats.ms,stats.count,stats.value]);
    const old={...raw,ms:0,count:0,value:0};
    assert.deepEqual(playerTiming(old),stats);
    assert.equal(stats.value,stats.count * 60_000/(ms || 1));
    assert.equal(receipt.value,stats.value);
    assert.equal(receipt.ms,ms);
    assert.deepEqual(parseBackup(makeBackup([receipt])),[receipt]);
    const lines=reportLines(state).join('\n');
    if (ms) { assert(stats.value > 0); assert(lines.includes(rate)); }
    return receipt;
  };
  const skip=check(host,4000,'00:04');
  assert.equal(skip.status,'skipped');
  const half=check(members[1],10_000,'00:10');
  assert.equal(half.status,'stopped');
  assert(recordDetail(half).some((line)=>line.includes('已记录接棒用时 10.0 秒')));
  const waiting=check(members[2],0);
  assert.equal(waiting.waitingTurn,true);
  assert(recordDetail(waiting).includes('接棒用时 —'));
  assert(recordDetail({...half,ms:0,value:0}).includes('未记录接棒用时'));
});

test('同样进度的八名成员每人各获一个不同主奖和一条不同评语', () => {
  for (const reason of ['timeout','host']) for (const count of [0,40,96]) {
    for (const fixture of [() => 0, () => .9999]) {
      const rows = Array.from({length:8}, (_, i) => ({id:String(i), full:false, count, total:100, errors:0}));
      decorateRanking(rows, {mode:'race',startAt:0,endAt:300,finishReason:reason}, fixture);
      assert.equal(new Set(rows.map((row) => row.mainAward.label)).size, 8);
      assert.equal(new Set(rows.map((row) => row.comment)).size, 8);
      assert(rows.every((row) => row.mainAward.reason.includes(count + ' / 100')));
    }
  }
});

test('未完接力按实际进度排列，尚未轮到的成员在结算、终端和备份中保留候场说明', (t) => {
  const {room, members, host, start} = playing(t, 3, 'relay','easy');
  const round = start();
  room.command(host,{type:'skip',round:round.id,turn:0}, round.startAt + 1);
  room.command(members[1],{type:'submit',round:round.id,turn:1,base:0,edit:1,text:round.prompt.lines[1].slice(0,4)},round.startAt + 2);
  room.advance(round.endAt + 1);
  assert.equal(round.result.ranking[0].id, members[1].id);
  const waiting = round.result.ranking.find((row) => row.id === members[2].id);
  assert(waiting.waitingTurn);
  assert.equal(waiting.mainAward.kind, 'waiting');
  assert(!round.result.awards.some((award) => award.id === waiting.id && award.kind === 'camp'));
  const state = room.snapshot(members[2]);
  assert.match(reportLines(state).join('\n'), /未轮到下一棒/);
  const row = personalRecord(state);
  assert.deepEqual(parseBackup(makeBackup([row])), [row]);
  assert(recordDetail(row).includes('未轮到下一棒'));
});

test('单练评语从符合成绩的候选中抽取，跨重载保留原文', () => {
  assert.notEqual(selectComment({full:false,count:0,total:20},()=>0),selectComment({full:false,count:0,total:20},()=>.99));
  let saved;
  const practice=new Practice({load:()=>null,save:()=>{},saveResult:(result)=>{saved=JSON.parse(JSON.stringify(result));}});
  practice.start('hard');
  practice.finish(1000);
  const comment=practice.snapshot().round.result.comment;
  assert(comment);
  const restore=new Practice();
  assert(restore.restore(saved));
  assert.equal(restore.snapshot().round.result.comment,comment);
  assert.equal(restore.snapshot().difficulty,'hard');
  restore.start();
  assert.equal(restore.snapshot().difficulty,'hard');
});

test('重启恢复已经逾时的场次时，首次结算会把评语写回存档', (t) => {
  const { room, members, start } = playing(t, 2, 'race');
  start(Date.now() - 600_000);
  const read = (data, save) => new Room(JSON.parse(JSON.stringify(data)), save, true);
  let saved;
  const restored = read(room.data, (data) => { saved = JSON.parse(JSON.stringify(data)); });
  assert.equal(restored.data.round.finishReason, 'timeout');
  assert(saved?.round.result.ranking.every((member) => member.comment));
  const reopened = read(saved, () => { throw Error('已有成绩无需重新生成'); });
  assert.deepEqual(reopened.snapshot(members[0]).round.result, saved.round.result);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Room } from '../room.js';
import { Practice } from '../public/practice.js';
import { portableDraft } from '../public/history.js';
import { roomEditJournal } from '../public/room-edit-journal.js';
import { chars, correctCount, judgeBuffer, judgeCommit, nextRequiredPosition, skippedTypingPositions } from '../public/rules.js';

test('英文可跳过，独立数字照打，进度仍使用原文位置', () => {
  const text = 'AES 𠀀用 UTF-8 装 8 组，末尾 C++17。';
  const glyphs = chars(text);
  const optional = skippedTypingPositions(glyphs);
  assert.equal(glyphs[nextRequiredPosition(glyphs, 0, optional)], '𠀀');
  assert.equal(glyphs[nextRequiredPosition(glyphs, 6, optional)], '装');
  const input = '𠀀用装8组末尾';
  const judged = judgeCommit(text, 0, input, undefined, true);
  assert.deepEqual(judged, { position:glyphs.length, mistake:false, errors:0, accepted:7 });
  assert.equal(correctCount(text, Infinity, true), 7);
  assert.equal(judgeCommit(text, 0, input).errors, 1);
  const typed = judgeCommit('甲B+树UTF-8。', 0, '甲B+树UTF-8。', undefined, true);
  assert.equal(typed.errors, 0);
  assert.equal(typed.position, chars('甲B+树UTF-8。').length);
  assert.equal(judgeBuffer('甲AES乙。', 1, '甲', '甲乙', true, true).position, 6);
});

test('新单练续打和导入保留英文跳过设置，旧草稿仍按原规则续练', () => {
  const practice = new Practice();
  practice.start('easy', {id:'demo', title:'对称加密', text:'用AES加密。'});
  practice.submit([{base:0, text:'用', edit:1}], 1000);
  const draft = portableDraft(practice.draftAt(1700));
  assert.equal(draft.prompt.skipEnglish, true);
  const resumed = new Practice();
  assert(resumed.resume(draft));
  resumed.submit([{base:1, text:'加密', edit:2}], 2000);
  assert.equal(resumed.phase, 'results');
  assert.deepEqual([resumed.result.count, resumed.result.total, resumed.result.errors], [3,3,0]);

  const old = new Practice();
  const {skipEnglish, ...originalPrompt} = draft.prompt;
  assert(old.resume({...draft, prompt:originalPrompt}));
  old.submit([{base:1, text:'AES加密', edit:2}], 2000);
  assert.equal(old.phase, 'results');
  assert.deepEqual([old.result.count, old.result.total, old.result.errors], [6,6,0]);
});

test('竞速和接力在服务端接受只录中文，提交成功并按可输入字数结算', (t) => {
  const text = 'AES用于加密，UTF-8。';
  for (const mode of ['race','relay']) {
    const select = () => ({prompt:{id:'crypto', title:'技术题',
      ...(mode === 'race' ? {text} : {lines:Array(4).fill(text)})}, rotation:{sequence:1}});
    const {room, member:host} = Room.create('1234567890', {mode}, () => {}, select);
    const peer = room.add('同伴', false);
    const stop = [host,peer].map((member) => room.connect(member, () => {}));
    t.after(() => { stop.forEach((close) => close()); clearTimeout(room.timer); });
    for (const member of [host,peer]) room.command(member, {type:'ready', value:true});
    room.command(host, {type:'start'});
    const round = room.data.round;
    assert.equal(room.snapshot(host).round.prompt.skipEnglish, true);
    const order = mode === 'race' ? [host,peer] : [host,peer,host,peer];
    order.forEach((member, index) => room.command(member, {type:'submit', retry:true, round:round.id,
      turn:mode === 'race' ? null : index, text:'用于加密', edit:1, base:0}, round.startAt + 1000 * (1 + index)));
    assert.equal(room.data.phase, 'results');
    const total = mode === 'race' ? 4 : 8;
    assert.deepEqual(round.result.ranking.map((row) => [row.full,row.count,row.total,row.errors]),
      [[true,total,total,0],[true,total,total,0]]);
  }
});

test('连接恢复后补交输入仍会越过英文，保留首个错字', () => {
  const files = new Map();
  const store = {keys:() => [...files.keys()], write:(key,value) => files.set(key,value),
    read:(key) => files.get(key), remove:(key) => files.delete(key)};
  const first = roomEditJournal(store, 'http://localhost:3270');
  const state = {code:'1234567890', self:'same-seat', number:1, phase:'playing', typing:{edit:0,position:0},
    round:{id:'round', prompt:{text:'甲AES乙丙。', skipEnglish:true}}};
  first.restore(state, null, true);
  const key = first.save({writer:first.writer, edit:1, parent:0, base:0, text:'甲乙错字'}, 1);
  const [edit] = roomEditJournal(store, 'http://localhost:3270').restore(state, null, true);
  assert.equal(edit.key, key);
  assert.equal(edit.payload.text, '甲乙错');
  assert.equal(edit.after.position, 5);
  assert.equal(edit.after.mistake, true);
});

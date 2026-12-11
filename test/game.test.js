import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Room } from '../room.js';
import { choosePrompt, drawPrompt, nextPrompt } from '../public/prompts.js';
import { acceptsDraft, chars, correctCount, judgeCommit, judgeEdit, judgeBuffer, nextInputSequence } from '../public/rules.js';

test('清理长期离线的观众时保留主持人，过期申请有界，旧存档缺少主持人时可接管', () => {
  const {room, member:host} = Room.create('abcdefghij', {nickname:'房主'}, () => {});
  room.command(host, {type:'watch'});
  host.offlineAt = 1;
  for (let i = 0; i < 31; i++) room.add('曾经观战', true, false, 'request-' + i).offlineAt = 1;
  for (let i = 0; i < 65; i++) {
    room.add('新观众', true, false, 'new-' + i).offlineAt = 1;
    assert.equal(room.data.members.length,32);
    assert.equal(room.hostMember,host);
    assert(room.data.entryLedger.retired.length < 64);
  }
  assert.equal(room.data.entryLedger.generation,1);
  assert.equal(room.data.entryLedger.retired.length,1);
  const player = room.add('录入成员',false);
  room.data.host = '旧存档中被清退的主持人';
  const close = room.connect(player,() => {});
  assert.equal(room.hostMember, player);
  close(); clearTimeout(room.timer);
});

function table(mode = 'race') {
  const { room, member: a } = Room.create('1234567890', { nickname: '小周', mode }, () => {});
  const b = room.add('圆圆', false);
  const w = room.add('大福', true);
  const events = [];
  const stopA = room.connect(a, () => {});
  const stopB = room.connect(b, () => {});
  const stopW = room.connect(w, (event) => events.push(event));
  const command = (m, type, options = {}, time = Date.now()) => room.command(m, { type, ...options }, time);
  command(a, 'ready', { value: true });
  command(b, 'ready', { value: true });
  command(a, 'start');
  const round = room.data.round;
  const edit = (member, text, { base = 0, n = 1, turn = null, delta = 3000 } = {}) =>
    command(member, 'submit', { round: round.id, turn, base, text, edit: n, seq: n }, round.startAt + delta);
  const dispose = () => {
    stopA();
    stopB();
    stopW();
    clearTimeout(room.timer);
  };
  return { room, a, b, w, events, command, round, edit, stopB, dispose };
}

test('房主在大厅统一选择小鹤键位，并行和接力只接受匹配的键码', async (t) => {
  for (const mode of ['race','relay']) await t.test(mode, (t) => {
    const prompt = mode === 'race' ? {id:'keys', title:'键位', text:'开始。'} :
      {id:'keys', title:'键位', lines:['开始。','工作。','音乐。','你们。']};
    const {room,member:host} = Room.create('1234567890', {mode}, () => {}, () => ({prompt}));
    const guest = room.add('队友', false);
    const stopHost = room.connect(host, () => {});
    let stopGuest = room.connect(guest, () => {});
    t.after(() => { stopHost(); stopGuest(); clearTimeout(room.timer); });
    const select = {type:'input-rule', inputRule:'xiaohe-keys'};
    assert.equal(room.snapshot(host).inputRule, 'text');
    assert.throws(() => room.command(guest,select), /只有主持人/);
    for (const member of [host,guest]) room.command(member,{type:'ready',value:true});
    room.command(host,select);
    assert.equal(room.snapshot(guest).inputRule, 'xiaohe-keys');
    assert(!room.seated.some((m) => m.ready));
    for (const member of [host,guest]) room.command(member,{type:'ready',value:true});
    room.command(host,{type:'start'});
    const {round} = room.data;
    const now = round.startAt + 100;
    const turn = mode === 'relay' ? 0 : null;
    assert.equal(round.inputRule, 'xiaohe-keys');
    assert.throws(() => room.command(host, {...select,inputRule:'text'}, now), /会话状态/);
    const submit = (member, edits, active = turn) => room.command(member,
      {type:'edit-batch',retry:true,round:round.id,turn:active,edits}, now);
    const record = round.records?.[host.id] ?? round.turns[0];
    submit(host, [{base:0,edit:1,text:'开'}]);
    submit(host, [{base:0,edit:1,text:'开'}]);
    assert.equal(record.position,0);
    assert.equal(record.errors,1);
    assert.equal(record.mistakes[0].char,'开');
    submit(host, [{base:0,edit:2,text:'kd'},{base:1,edit:3,text:'ui'}]);
    assert.equal(record.position,3);
    assert.equal(record.mistake,false);
    stopGuest();
    stopGuest = room.connect(guest, () => {});
    assert.equal(room.snapshot(guest).round.inputRule,'xiaohe-keys');
    if (mode === 'race') {
      submit(guest,[{base:0,edit:1,text:'kd'},{base:1,edit:2,text:'ui'}]);
      assert.equal(room.data.phase,'results');
      assert.equal(round.result.ranking.length,2);
    } else {
      assert.equal(round.active,1);
      assert.throws(() => submit(host,[{base:0,edit:4,text:'gs'}],1),/当前不能输入/);
      submit(guest,[{base:0,edit:1,text:'gs'},{base:1,edit:2,text:'zo'}],1);
      assert.equal(round.active,2);
    }
  });
});

test('原座位校时重连后首个拼音即可共享，迟到的组字不会盖过清空', (t) => {
  const {room, b, w, events, command, round, stopB, dispose} = table();
  t.after(dispose);
  const at = round.startAt + 100;
  const fast = nextInputSequence(0, null, null, at + 90000);
  const send = (text, seq) => command(b,'draft',{round:round.id,turn:null,text,seq},at);
  send("kd'ui",fast);
  stopB();
  assert.equal(room.drafts.get(b.id).text,'');
  const count = events.filter((event) => event.type === 'draft').length;
  send('old',fast + 20);
  assert.equal(events.filter((event) => event.type === 'draft').length,count);
  const close = room.connect(b,() => {});
  t.after(close);
  const state = room.snapshot(b);
  assert.equal(state.typing.draftSeq,fast);
  assert.equal(state.typing.edit,0);
  assert(!Object.hasOwn(room.snapshot(w).round.records[b.id],'draftSeq'));
  send('old',fast);
  assert.equal(room.drafts.get(b.id).text,'');
  const seq = nextInputSequence(0,state.typing,null,at);
  send("ni'mh",seq);
  assert.equal(events.at(-1).text,"ni'mh");
  assert.equal(seq,fast+1);
  assert.equal(nextInputSequence(0,{edit:seq}, {seq:seq+3},at),seq+4);
  assert.equal(acceptsDraft({seq,turn:null,text:''},{seq,text:'old'}),false);
  assert.equal(acceptsDraft({seq,turn:0,text:'abc'},{seq:3,turn:1,text:'de'}),true);
  assert.equal(room.snapshot(b).typing.position,0);
});

test('逐字判题接受成段提交和对应标点，已计错字不会被删除操作抵消', () => {
  const text = '你好，世界。';
  assert.deepEqual(judgeEdit(text, 0, '', '你好,错界'), { position: 3, wrong: '错界', errors: 1 });
  assert.deepEqual(judgeEdit(text, 3, '错界', '错'), { position: 3, wrong: '错', errors: 0 });
  assert.deepEqual(judgeEdit(text, 3, '错', '世界.'), { position: 6, wrong: '', errors: 0 });
  assert.equal(correctCount(text), 4);
});

test('两个终端用同一座位时，重复送达只记一次，另一条差错链不能接到相同位置', (t) => {
  const {room,a,w,command,round,dispose}=table();
  t.after(dispose);
  const first={base:0,text:'龖',edit:10,parent:0,writer:'aaaaaaaaaaaaaaaa'};
  const submit=(edit)=>command(a,'edit-batch',{retry:true,round:round.id,turn:null,edits:[edit]},round.startAt+100);
  submit(first);submit(first);
  assert.throws(()=>submit({...first,writer:'bbbbbbbbbbbbbbbb'}),/另一处/);
  assert.throws(()=>submit({...first,edit:11}),/另一处/);
  assert.throws(()=>submit({...first,edit:11,parent:10,parentWriter:'bbbbbbbbbbbbbbbb'}),/另一处/);
  assert.equal(room.data.round.records[a.id].errors,1);
  const state=room.snapshot(a);
  assert.equal(state.typing.writer,first.writer);
  assert(!('writer' in room.snapshot(w).round.records[a.id]));
  submit({...first,edit:11,parent:10,parentWriter:first.writer,text:round.prompt.text[0]});
  assert.equal(room.data.round.records[a.id].position,1);
});

test('并行及接力各完成整轮后才循环，接力换人数也不重复题材', () => {
  const count = 24;
  for (const mode of ['race', 'relay']) {
    let used = [];
    const titles = new Set();
    let last;
    for (let i = 0; i < count; i++) {
      const seats = 2 + i % 7;
      const selection = nextPrompt(mode, seats, used, 'easy', () => 0);
      assert(!titles.has(selection.prompt.title));
      if (mode === 'relay') assert.equal(selection.prompt.lines.length, seats * 2);
      titles.add(selection.prompt.title);
      used = selection.used;
      last = selection.prompt.title;
    }
    const rollover = nextPrompt(mode, 8, used, 'easy', () => 0.999);
    assert.notEqual(rollover.prompt.title, last);
    assert.equal(rollover.used.length, count + 1);
  }
  let workflows = [];
  for (let i = 0; i < count; i++) {
    const { prompt, used } = nextPrompt('relay', 8, workflows, 'easy', () => 0);
    workflows = used;
    for (let seats = 2; seats <= 8; seats++) {
      const lengths = prompt.lines.slice(0, seats * 2).map((line) => correctCount(line));
      assert.equal(lengths.length, seats * 2);
      assert.ok(Math.max(...lengths) - Math.min(...lengths) <= 6, prompt.title);
    }
  }
  const legacy = choosePrompt('relay', 2, []);
  assert.notEqual(choosePrompt('relay', 5, [legacy.id]).title, legacy.title);
});

test('接力移出当棒成员后保留确认进度，跳过后续棒，存盘失败时可以重试', (t) => {
  const {room, member:host} = Room.create('abcdefghij', {mode:'relay'}, () => {});
  const guest = room.add('访客', false);
  const events = [];
  const closeHost = room.connect(host, () => {});
  const closeGuest = room.connect(guest, (event) => events.push(event));
  const save = room.save;
  t.after(() => { room.save = save; closeHost(); closeGuest(); clearTimeout(room.timer); });
  const command = (member, type, fields = {}, at) => room.command(member, {type,...fields}, at);
  for (const member of [host, guest]) command(member, 'ready', {value:true});
  command(host, 'start');
  const {id, startAt, prompt} = room.data.round;
  const submit = (member, turn, text, elapsed) =>
    command(member, 'submit', {round:id, turn, text, base:0, edit:1}, startAt + elapsed);
  submit(host, 0, prompt.lines[0], 1000);
  submit(guest, 1, prompt.lines[1].slice(0,3), 1500);
  command(guest, 'draft', {round:id, turn:1, text:'pin', seq:2}, startAt + 1600);
  const kick = () => command(host, 'kick', {memberId:guest.id}, startAt + 1800);
  const revision = room.data.revision;
  room.save = (_, deferred, required) => {
    assert.equal(deferred, false);
    assert.equal(required, true);
    throw Error('write failure');
  };
  assert.throws(kick, /write failure/);
  assert.equal(room.data.revision, revision);
  assert.equal(room.find(guest.token), guest);
  assert(room.online(guest.id));
  assert.equal(room.drafts.get(guest.id).text, 'pin');
  assert(!events.some((event) => event.type === 'removed'));
  room.save = save;
  kick();
  assert.equal(room.find(guest.token), undefined);
  assert.equal(room.data.round.active, 2);
  assert.deepEqual(room.data.round.turns.map((turn) => turn.status), ['done','skipped','active','skipped']);
  assert.deepEqual(events.at(-1), {type:'removed'});
  const removedRevision = room.data.revision;
  closeGuest();
  assert.equal(room.data.revision, removedRevision);
  assert.throws(() => submit(guest, 1, prompt.lines[1], 1801), {status:401});
  const returned = room.add(guest.name, false);
  assert.equal(returned.seat, null);
  submit(host, 2, prompt.lines[2], 2400);
  const [win, removed] = room.data.round.result.ranking;
  assert.equal(win.place, 1);
  assert.equal(removed.name, guest.name);
  assert.equal(removed.status, 'removed');
  assert.deepEqual(removed.turns.map((turn) => [turn.status,turn.count,turn.ms]), [
    ['skipped',correctCount(prompt.lines[1],3),800], ['skipped',0,null]
  ]);
});

test('竞速移出成员后剩余录入者能结算，已完成的成绩保留', (t) => {
  for (const complete of [true, false]) {
    const {room, member:host} = Room.create('abcdefghij', {}, () => {});
    const peer = room.add('成员', false);
    const close = [host,peer].map((member) => room.connect(member, () => {}));
    t.after(() => { close.forEach((stop) => stop()); clearTimeout(room.timer); });
    for (const member of [host, peer]) room.command(member, {type:'ready', value:true});
    room.command(host, {type:'start'});
    const {id, startAt, prompt} = room.data.round;
    const submit = (member, text, elapsed) => room.command(member,
      {type:'submit', round:id, base:0, edit:1, text}, startAt + elapsed);
    submit(peer, complete ? prompt.text : prompt.text.slice(0,3), 1000);
    room.command(host, {type:'kick', memberId:peer.id}, startAt + 1200);
    assert.equal(room.data.phase, 'playing');
    submit(host, prompt.text, 1800);
    const ranking = room.data.round.result.ranking;
    assert.deepEqual(ranking.map((row) => [row.name,row.status,row.ms,row.place]), complete
      ? [[peer.name,'completed',1000,1],[host.name,'completed',1800,2]]
      : [[host.name,'completed',1800,1],[peer.name,'removed',1200,undefined]]);
  }
});

test('房间可以共用选题记录，失败的场次仍在大厅', (t) => {
  let rotation;
  let fault = false;
  const select = (mode, count) => drawPrompt(rotation, mode, count);
  const save = (data) => {
    if (fault) throw Error('write failure');
    if (data.promptRotation?.sequence > (rotation?.sequence ?? 0)) rotation = data.promptRotation;
  };
  const readyRoom = (code) => {
    const { room, member } = Room.create(code, {}, save, select);
    const peer = room.add('第二位', false);
    const close = [member, peer].map((player) => room.connect(player, () => {}));
    t.after(() => { close.forEach((stop) => stop()); clearTimeout(room.timer); });
    for (const player of [member, peer]) room.command(player, { type: 'ready', value: true });
    return { room, member };
  };
  const first = readyRoom('1111111111');
  const second = readyRoom('2222222222');
  first.room.command(first.member, { type: 'start' });
  fault = true;
  assert.throws(() => second.room.command(second.member, { type: 'start' }), /write failure/);
  assert.equal(second.room.data.phase, 'lobby');
  assert.equal(rotation.sequence, 1);
  fault = false;
  second.room.command(second.member, { type: 'start' });
  assert.notEqual(second.room.data.round.prompt.id, first.room.data.round.prompt.id);
  assert.equal(rotation.sequence, 2);
});

test('竞速记录服务端完赛先后，支持多字上屏、退格草稿和重连', (t) => {
  const { room, a, b, w, round, command, edit, events, stopB, dispose } = table();
  t.after(dispose);
  assert.equal(room.data.phase, 'countdown');
  assert.throws(() => edit(a, '任意文字', { delta: -2000 }), /当前不能输入/);
  const after = round.startAt + 50;
  const prefix = round.prompt.text.slice(0, 3);
  assert.throws(() => command(w, 'submit', { round: round.id, text: prefix, edit: 1, base: 0 }, after), /当前不能输入/);
  command(a, 'draft', { round: round.id, turn: null, text: 'dale go', seq: 10 }, after);
  command(a, 'draft', { round: round.id, turn: null, text: 'dale', seq: 11 }, after + 1);
  command(a, 'draft', { round: round.id, turn: null, text: 'dale go', seq: 9 }, after + 2);
  assert.equal(events.at(-1).text, 'dale');
  command(a, 'submit', { round: round.id, turn: null, text: prefix, edit: 1, base: 0, seq: 12 }, after + 3);
  assert.equal(events.at(-2).text, '');
  assert.equal(round.records[a.id].position, 3);
  edit(a, prefix, { n: 1 });
  assert.equal(round.records[a.id].position, 3);
  edit(b, prefix, { delta: 3600 });
  stopB();
  assert.equal(room.snapshot(b).typing.position, 3);
  const stopAgain = room.connect(b, () => {});
  t.after(stopAgain);
  assert.equal(room.snapshot(b).members.find((m) => m.id === b.id).online, true);
  edit(a, round.prompt.text.slice(3), { base: 3, n: 2, delta: 5000 });
  assert.equal(room.data.phase, 'playing');
  edit(b, round.prompt.text.slice(3), { base: 3, n: 2, delta: 9400 });
  assert.equal(room.data.phase, 'results');
  assert.deepEqual(round.result.ranking.map(({ name, ms }) => [name, ms]), [['小周', 5000], ['圆圆', 9400]]);
  assert.ok(round.result.awards.some((award) => award.kind === 'turtle' && award.name === '圆圆'));
  assert.equal(round.result.awards.filter((award) => award.kind === 'clean').length, 2);
  const snapshot = room.snapshot(w);
  assert.equal(JSON.stringify(snapshot).includes(a.token), false);
  command(a, 'rematch', {}, round.startAt + 9450);
  assert.equal(room.data.phase, 'lobby');
  assert.equal(room.data.code, '1234567890');
  assert.equal(room.data.used.length, 1);
});

test('竞速到时结算，未完成名单独标记', (t) => {
  const { room, a, round, edit, dispose } = table();
  t.after(dispose);
  edit(a, round.prompt.text);
  assert.equal(room.advance(round.endAt), true);
  assert.equal(room.data.phase, 'results');
  assert.deepEqual(round.result.ranking.map(({ full, place }) => [full, place]), [[true, 1], [false, undefined]]);
  assert.ok(!round.result.awards.some((award) => award.kind === 'turtle'));
});

test('接力只允许当棒输入，跳过留痕，正式排名按完整的两棒计算', (t) => {
  const { room, a, b, round, command, edit, dispose } = table('relay');
  t.after(dispose);
  assert.throws(() => edit(b, round.prompt.lines[0], { turn: 0 }), /当前不能输入/);
  edit(a, round.prompt.lines[0], { turn: 0, delta: 1800 });
  assert.equal(round.active, 1);
  assert.equal(round.turns[1].startAt, round.startAt + 1800);
  assert.throws(() => command(b, 'skip', { round: round.id, turn: 1 }), /只有主持人/);
  command(a, 'skip', { round: round.id, turn: 1 }, round.startAt + 4000);
  assert.equal(round.turns[1].status, 'skipped');
  edit(a, round.prompt.lines[2], { turn: 2, delta: 7500 });
  edit(b, round.prompt.lines[3], { turn: 3, delta: 9100 });
  assert.equal(room.data.phase, 'results');
  assert.equal(round.result.ms, 9100);
  assert.equal(round.result.ranking[0].ms, 1800 + 3500);
  assert.equal(round.result.ranking[0].place, 1);
  assert.equal(round.result.ranking[1].place, undefined);
  assert.equal(round.result.ranking[1].turns[0].ms, 2200);
  assert.ok(round.result.awards.some((award) => award.kind === 'steady' && award.name === '小周'));
});

test('满桌八人和竞赛中后来者进入观战，房主可以释放大厅掉线座位', (t) => {
  const { room, member: host } = Room.create('1234567890', {}, () => {});
  const watchers = [];
  const stop = [];
  t.after(() => {
    for (const close of stop) close();
    clearTimeout(room.timer);
  });
  stop.push(room.connect(host, () => {}));
  const others = [];
  for (let i = 1; i < 8; i++) {
    const player = room.add('朋友' + i, false);
    assert.equal(player.seat, i);
    others.push(player);
  }
  watchers.push(room.add('满桌候补', false));
  assert.equal(watchers[0].seat, null);
  room.command(host, { type: 'release-offline' });
  assert.equal(room.seated.length, 1);
  const player = others[0];
  stop.push(room.connect(player, () => {}));
  room.command(player, { type: 'sit', seat: 1 });
  for (const m of [player, host]) room.command(m, { type: 'ready', value: true });
  room.command(host, { type: 'start' });
  assert.equal(room.add('开局后赶到的朋友', false).seat, null);
});

test('换空位保留就绪，同座操作不广播，观众首次入座仍需就绪', (t) => {
  const { room, member: host } = Room.create('1234567890', {}, () => {});
  const player = room.add('已就绪成员', false);
  const watcher = room.add('查看成员', true);
  const connections = [host, player, watcher].map((member) => room.connect(member, () => {}));
  t.after(() => {
    connections.forEach((stop) => stop());
    clearTimeout(room.timer);
  });
  for (const member of [host, player]) room.command(member, { type: 'ready', value: true });
  const revision = room.data.revision;
  room.command(player, { type: 'sit', seat: player.seat });
  assert.equal(room.data.revision, revision);
  for (const seat of [host.seat, -1, 8, 2.5, '2']) {
    assert.throws(() => room.command(player, { type: 'sit', seat }), /位置已被占用/);
  }
  assert.equal(room.data.revision, revision);
  assert.equal(player.seat, 1);
  assert.equal(player.ready, true);

  room.command(watcher, { type: 'sit', seat: 2 });
  assert.equal(watcher.ready, false);
  room.command(watcher, { type: 'watch' });
  room.command(player, { type: 'sit', seat: 2 });
  assert.deepEqual(room.snapshot(watcher).members.find((member) => member.id === player.id), {
    id: player.id, name: player.name, seat: 2, ready: true, online: true
  });
  room.command(host, { type: 'sit', seat: 6 });
  assert.equal(host.ready, true);
  room.command(host, { type: 'start' });
  assert.equal(room.data.phase, 'countdown');
});

test('原生组字重新提交已确认前缀时，只判多出来的正文', () => {
  const text = '末班地铁剩下最后一个座位。';
  for (const value of ['末班地铁', '末班末班地铁', '地铁']) {
    const result = judgeBuffer(text, 2, '末班', value, true);
    assert.deepEqual(result, { position: 4, mistake: false, errors: 0, prefix: '末班地铁', value: '末班地铁', text: '地铁' });
  }
  const repeatedEvent = judgeBuffer(text, 4, '末班地铁', '末班地铁');
  assert.equal(repeatedEvent.position, 4);
  assert.equal(repeatedEvent.errors, 0);
  const genuineWrong = judgeBuffer(text, 2, '末班', '末班末班', true);
  assert.equal(genuineWrong.errors, 1);
  assert.equal(genuineWrong.mistake, true);
  const partialNativeDeletion = judgeBuffer(text, 2, '末班', '末');
  assert.equal(partialNativeDeletion.value, '末班');
  assert.equal(partialNativeDeletion.text, '');
  assert.equal(partialNativeDeletion.errors, 0);
  const withPunctuation = judgeBuffer('你好，世界。', 3, '你好,', '你好,世界.');
  assert.equal(withPunctuation.value, '你好,世界.');
  assert.equal(withPunctuation.errors, 0);
});

test('合并输入保留每次错误，只发送一次进度并隐藏玩家的输入缓冲', (t) => {
  const { room, a, b, w, round, command, events, dispose } = table();
  t.after(dispose);
  const ownerEvents = [];
  t.after(room.connect(a, (event) => ownerEvents.push(event)));
  const begin = round.startAt + 50;
  command(a, 'draft', { round: round.id, turn: null, text: 'da', seq: 11 }, begin);
  events.length = 0;
  ownerEvents.length = 0;
  command(a, 'edit-batch', { round: round.id, turn:null, edits: [
    { edit:1, base:0, text:'x', seq:8 },
    { edit:2, base:0, text:'', seq:9 },
    { edit:3, base:0, text:round.prompt.text.slice(0,2), seq:10 }
  ] }, begin + 1);
  assert.deepEqual(events.map((event) => event.type), ['progress']);
  assert.equal(events[0].record.errors, 1);
  assert.equal(events[0].record.position, 2);
  assert.equal(Object.hasOwn(events[0].record, 'wrong'), false);
  assert.equal(Object.hasOwn(events[0], 'typing'), false);
  assert.equal(ownerEvents.at(-1).typing.edit, 3);
  assert.equal(room.drafts.get(a.id).text, 'da');
  const before = JSON.stringify(round.records[b.id]);
  assert.throws(() => command(b, 'edit-batch', { round:round.id, turn:null, edits: [
    { edit:1, base:0, text:'x', seq:1 }, { edit:2, base:77, text:'y', seq:2 }
  ] }, begin + 2), /输入进度已更新/);
  assert.equal(JSON.stringify(round.records[b.id]), before);
  const state = room.snapshot(w);
  assert.equal(state.round.records[a.id].position, 2);
  assert.equal(state.typing, null);
});

test('逗号可以略过，多字上屏保留正确前缀，第一处错误后可直接重打', () => {
  const target = '有人在天台种了一盆薄荷。起风的时候，屋顶像刚刷完牙。';
  const prefix = target.split('，')[0];
  const position = chars(prefix).length;
  for (const punctuation of ['', ',', '，']) {
    const result = judgeBuffer(target, position, prefix, prefix + punctuation + '屋定像刚刷', true);
    assert.equal(result.position, position + 2);
    assert.equal(result.value, prefix + punctuation + '屋');
    assert.equal(result.mistake, true);
    assert.equal(result.errors, 1);
    assert.deepEqual(judgeCommit(target, result.position, '顶像'), {
      position: position + 4, mistake: false, errors: 0, accepted: 2
    });
  }
  assert.deepEqual(judgeEdit(target, position, '', '屋顶'), { position: position + 3, wrong: '', errors: 0 });
  assert.deepEqual(judgeEdit(target, position, '', '?屋顶'), { position, wrong: '?屋顶', errors: 1 });
});

test('直接重输能接续旧进度、重复选错时记错，观众只收到正式进度', (t) => {
  const { room, a, w, round, command, events, dispose } = table('relay');
  t.after(dispose);
  round.prompt.lines[0] = '屋顶像刚刷完牙。';
  const ownerEvents = [];
  t.after(room.connect(a, (event) => ownerEvents.push(event)));
  const now = round.startAt + 50;
  const send = (retry, edit, base, text) =>
    command(a, 'edit-batch', { round: round.id, turn: 0, retry, edits: [{ edit, base, text, seq: edit }] }, now + edit);
  const readTurn = () => room.snapshot(w).round.turns[0];
  send(false, 1, 0, '屋定');
  assert.equal(room.snapshot(a).typing.wrong, '定');
  send(true, 2, 1, '定顶像');
  assert.deepEqual(ownerEvents.at(-1).typing, { edit: 2, position: 1, wrong: '', mistake: true });
  assert.equal(readTurn().errors, 2);
  assert.equal(readTurn().position, 1);
  assert.equal(events.at(-1).record.mistake, undefined);
  assert.equal(events.at(-1).typing, undefined);
  send(true, 3, 1, '');
  assert.equal(room.snapshot(a).typing.mistake, true);
  send(true, 4, 1, '顶像刚刷完牙');
  assert.equal(round.active, 1);
  assert.equal(readTurn().status, 'done');
  assert.equal(readTurn().errors, 2);
});

test('连续标点和句末标点可略过，全桌排名继续按完整正文计分', () => {
  const target = '你好，“世界”。';
  for (const input of ['你好世界', '你好,"世界".', '你好"世界".', '你好，“世界”。']) {
    assert.deepEqual(judgeEdit(target, 0, '', input), {
      position: chars(target).length, wrong: '', errors: 0
    });
  }
  assert.deepEqual(judgeEdit('你好。', 0, '', '你好'), { position: 3, wrong: '', errors: 0 });
});

test('房主可以提前结算竞速，保留完整成绩和未完成的进度', (t) => {
  const { room, a, b, w, round, command, edit, dispose } = table();
  t.after(dispose);
  const finish = { round: round.id };
  assert.throws(() => command(a, 'end-round', finish, round.startAt - 1000), /状态已更新/);
  const ending = round.startAt + 7000;
  assert.throws(() => command(b, 'end-round', finish, round.startAt + 1), /只有主持人/);
  assert.throws(() => command(w, 'end-round', finish, round.startAt + 1), /只有主持人/);
  assert.throws(() => command(a, 'end-round', { round: 'old' }, round.startAt + 1), /当前录入批次已切换/);
  edit(a, round.prompt.text, { delta: 2000 });
  edit(b, round.prompt.text.slice(0, 4), { delta: 5000 });
  command(a, 'end-round', finish, ending);
  assert.equal(room.data.phase, 'results');
  assert.equal(round.finishReason, 'host');
  assert.equal(round.finishedAt, ending);
  assert.deepEqual(round.result.ranking.map(({ full, place, ms }) => [full, place, ms]), [
    [true, 1, 2000], [false, undefined, 7000]
  ]);
  assert.equal(round.records[b.id].position, 4);
  assert.throws(() => command(a, 'end-round', finish, ending + 10), /状态已更新/);
  command(a, 'rematch', {}, ending + 20);
  assert.equal(room.data.phase, 'lobby');
});

test('提前结束接力保留已完成棒，只截停当前棒和未开始棒', (t) => {
  const { room, a, b, round, command, edit, dispose } = table('relay');
  t.after(dispose);
  edit(a, round.prompt.lines[0], { turn: 0, delta: 1000 });
  edit(b, round.prompt.lines[1].slice(0, 2), { turn: 1, delta: 1500 });
  const ending = round.startAt + 3000;
  command(a, 'end-round', { round: round.id }, ending);
  assert.equal(room.data.phase, 'results');
  assert.equal(round.finishReason, 'host');
  assert.deepEqual(round.turns.map(({ status, doneAt }) => [status, doneAt]), [
    ['done', round.startAt + 1000], ['unfinished', ending], ['unfinished', null], ['unfinished', null]
  ]);
  const interruptedTurn = round.result.ranking.find((row) => row.id === b.id).turns[0];
  assert.equal(interruptedTurn.count, correctCount(round.prompt.lines[1], 2));
  assert.equal(interruptedTurn.ms, 2000);
  assert.ok(round.result.ranking.every((row) => !row.full));
});

test('房主失去连接后，在线玩家接手本局，原房主恢复时不会夺回操作权', (t) => {
  const { room, member: host } = Room.create('1234567890', {}, () => {});
  const other = room.add('仍在线的朋友', false);
  const stopHost = room.connect(host, () => {});
  const stopOther = room.connect(other, () => {});
  t.after(() => { stopOther(); clearTimeout(room.timer); });
  for (const member of [host, other]) room.command(member, { type: 'ready', value: true });
  room.command(host, { type: 'start' });
  const round = room.data.round;
  stopHost();
  assert.equal(room.data.host, host.id);
  const transferTime = host.offlineAt + 45_001;
  assert.equal(room.advance(transferTime), true);
  assert.equal(room.data.host, other.id);
  const reconnect = room.connect(host, () => {});
  t.after(() => { reconnect(); clearTimeout(room.timer); });
  assert.throws(() => room.command(host, { type: 'end-round', round: round.id }, transferTime + 1), /只有主持人/);
  room.command(other, { type: 'end-round', round: round.id }, transferTime + 2);
  assert.equal(room.data.phase, 'results');
});

test('接力超时结束时，已完成棒保留，当前和待上场的棒未完成', (t) => {
  const { room, a, round, edit, dispose } = table('relay');
  t.after(dispose);
  edit(a, round.prompt.lines[0], { turn: 0, delta: 1500 });
  assert.equal(room.advance(round.endAt), true);
  assert.equal(round.finishReason, 'timeout');
  assert.deepEqual(round.turns.map(({ status }) => status), ['done', 'unfinished', 'unfinished', 'unfinished']);
  assert.equal(round.turns[1].doneAt, round.endAt);
  assert.equal(round.turns[2].doneAt, null);
  assert.equal(round.result.ms, round.endAt - round.startAt);
});

test('原成员全部离线满保护期，在线查看者可在原房续局，先归档且仍以查看身份留下', (t) => {
  let archived, diskUnavailable = false;
  const save = (data, deferred, required) => {
    if (!required || data.phase !== 'results') return;
    if (diskUnavailable) throw new Error('模拟存盘失败');
    archived = structuredClone(data.round.result);
    data.historyLast = data.number;
  };
  const {room, member:host} = Room.create('1234567890', {mode:'relay',difficulty:'hard'}, save);
  const peer = room.add('原队友',false), viewer = room.add('等下一局',true), absent = room.add('离线观众',true);
  let closeHost = room.connect(host, () => {});
  const closePeer = room.connect(peer, () => {}), closeViewer = room.connect(viewer, () => {});
  t.after(() => { closeViewer(); clearTimeout(room.timer); });
  for (const p of [host,peer]) room.command(p,{type:'ready',value:true});
  room.command(host,{type:'start'});
  const round = room.data.round;
  const request = {type:'reopen-lobby',round:round.id};
  assert.throws(() => room.command(viewer,request,round.startAt), /状态已更新/);
  room.command(host,{type:'end-round',round:round.id},round.startAt+1);
  closePeer();
  assert.equal(room.snapshot(viewer).reopenLobby, undefined);
  assert.throws(() => room.command(viewer,request,round.startAt+60_000), /暂时无法/);
  closeHost();
  const first = room.lobbyReopenAt();
  assert.equal(room.snapshot(viewer).reopenLobby,'waiting');
  assert.equal(room.entryInfo().mayReopen,true);
  assert.throws(() => room.command(viewer, request, first - 1), /暂时无法/);
  closeHost = room.connect(host, () => {});
  assert.equal(room.entryInfo().mayReopen,undefined);
  assert.throws(() => room.command(viewer,request,first + 1), /暂时无法/);
  closeHost();
  const at = room.lobbyReopenAt();
  assert.throws(() => room.command(absent, request, at), /暂时无法/);
  assert.throws(() => room.command(viewer, {...request,round:'前一批次'}, at), /暂时无法/);
  assert.throws(() => room.command(viewer, {type:'rematch'}, at), /只有主持人/);
  diskUnavailable = true;
  assert.throws(() => room.command(viewer,request,at), /存盘失败/);
  assert.equal(room.data.round,round);
  diskUnavailable = false;
  room.command(viewer, request, at);
  assert.deepEqual(archived,round.result);
  assert.equal(room.data.historyLast,1);
  assert.equal(room.seated.length,0);
  assert.equal(room.data.host,host.id);
  assert.equal(room.data.mode,'relay');
  assert.equal(room.data.difficulty,'hard');
  assert.throws(() => room.command(viewer,request,at), /状态已更新/);
  const newcomer = room.add('新成员',false);
  const closeNew = room.connect(newcomer, () => {});
  room.advance(at + 1);
  assert.equal(room.data.host,newcomer.id);
  assert.equal(viewer.seat,null);
  closeNew();
});

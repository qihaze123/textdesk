import assert from 'node:assert/strict';
import test from 'node:test';
import {Room} from '../room.js';
import {nextRoundReady, playerTurnStarting} from '../public/session-labels.js';
import {historyMenus} from '../terminal/history-menu.js';

function finished(t, mode = 'race') {
  const {room,member:host} = Room.create('next-round',{mode},() => {});
  const peer = room.add('队友',false), viewer = room.add('朋友',true);
  const leave = new Map([host,peer,viewer].map((m) => [m,room.connect(m,() => {})]));
  t.after(() => { for (const stop of leave.values()) stop(); clearTimeout(room.timer); });
  for (const m of [host,peer]) room.command(m,{type:'ready',value:true});
  room.command(host,{type:'start'});
  const round = room.data.round;
  room.command(host,{type:'end-round',round:round.id},round.startAt + 500);
  const ready = (m,value = true) => room.command(m,{type:'next-ready',round:round.id,value});
  return {room,host,peer,viewer,round,ready,leave};
}

test('成绩页各自就绪或取消，观众只看，原局成绩完整保留，快速续局重新抽题', (t) => {
  const {room,host,peer,viewer,round,ready} = finished(t,'relay');
  const result = structuredClone(round.result), originalSeats = room.seated.map((m) => m.seat);
  const start = () => room.command(host,{type:'start-next',round:round.id});
  assert.throws(start,/均在线并就绪/);
  assert.throws(() => ready(viewer),/录入成员/);
  ready(peer); ready(peer);
  assert.deepEqual(room.snapshot(host).nextReady,[peer.id]);
  assert.equal(nextRoundReady(room.snapshot(viewer)).canVote,false);
  ready(peer,false); ready(host); ready(peer);
  assert.equal(nextRoundReady(room.snapshot(host)).canStart,true);
  assert.equal(nextRoundReady(room.snapshot(peer)).canStart,false);
  assert.throws(() => room.command(peer,{type:'start-next',round:round.id}),/主持人/);
  const writes = [];
  room.save = (data) => { writes.push(data.phase); if (data.phase === 'results') data.historyLast = data.number; };
  start();
  assert.deepEqual(writes,['results','countdown']);
  assert.equal(room.data.number,2);
  assert.deepEqual(room.seated.map((m) => m.seat),originalSeats);
  assert.notEqual(room.data.round.prompt.id,round.prompt.id);
  assert.deepEqual(room.data.round.roster,round.roster);
  assert.deepEqual(round.result,result);
  assert.equal(room.snapshot(peer).nextReady,undefined);
  assert.throws(() => ready(peer,false),/状态已更新/);
});

test('返回大厅继承在线就绪，重进原成绩页找回选择，改设置和上一局的迟到请求不会误开', (t) => {
  const {room,host,peer,round,ready,leave} = finished(t);
  ready(host); ready(peer);
  leave.get(peer)(); leave.delete(peer);
  assert.equal(nextRoundReady(room.snapshot(host)).canStart,false);
  assert.throws(() => room.command(host,{type:'start-next',round:round.id}),/均在线并就绪/);
  leave.set(peer,room.connect(peer,() => {}));
  assert.equal(nextRoundReady(room.snapshot(host)).canStart,true);
  const loaded = new Room(structuredClone(room.data),() => {},true);
  t.after(() => clearTimeout(loaded.timer));
  assert.deepEqual(loaded.data.nextReady,[host.id,peer.id]);
  assert.equal(nextRoundReady(loaded.snapshot(loaded.hostMember)).canStart,false);
  assert.throws(() => room.command(host,{type:'rematch',round:'earlier'}),/当前成绩/);
  ready(host,false);
  room.command(host,{type:'rematch'}); // A host on an older client.
  assert.equal(host.ready,false);
  assert.equal(peer.ready,true);
  room.command(peer,{type:'sit',seat:5});
  assert.equal(peer.ready,true);
  room.command(host,{type:'difficulty',difficulty:'devil'});
  assert.equal(peer.ready,false);
  assert.throws(() => ready(peer),/状态已更新/);
});

test('旧成绩没有下一局选择，落盘失败保留选择和原成绩，再试只增加一局', (t) => {
  const {room,host,peer,round,ready} = finished(t);
  delete room.data.nextReady;
  assert.deepEqual(room.snapshot(host).nextReady,[]);
  ready(host); ready(peer);
  const start = () => room.command(host,{type:'start-next',round:round.id});
  let broken = 'results';
  room.save = (data) => {
    if (data.phase === broken) throw Error('存盘失败');
    if (data.phase === 'results') data.historyLast = data.number;
  };
  assert.throws(start,/存盘失败/);
  broken = 'countdown';
  assert.throws(start,/存盘失败/);
  assert.equal(room.data.round,round);
  assert.equal(room.data.number,1);
  assert.deepEqual(room.data.nextReady,[host.id,peer.id]);
  broken = '';
  start();
  assert.equal(room.data.number,2);
});

test('开场和接到自己的棒才返回输入，旁观、重复同步和已提交的成员继续看成绩', () => {
  const previous = {phase:'results',round:{id:'last'}};
  const race = {phase:'countdown',self:'a',round:{id:'next',mode:'race',roster:['a','b'],records:{a:{doneAt:null}}}};
  assert.equal(playerTurnStarting(previous,race),true);
  assert.equal(playerTurnStarting(previous,{...race,self:'c'}),false);
  assert.equal(playerTurnStarting(race,race),false);
  const playing = {...race,phase:'playing'};
  assert.equal(playerTurnStarting(race,playing),true);
  assert.equal(playerTurnStarting(playing,playing),false);
  assert.equal(playerTurnStarting(previous,{...playing,round:{...race.round,records:{a:{doneAt:100}}}}),false);
  for (const phase of ['lobby','results']) assert.equal(playerTurnStarting(playing,{...playing,phase}),false);
  const relay = {...playing,round:{...race.round,mode:'relay',active:0,turns:[{player:'b'},{player:'a'},{player:'a'}]}};
  assert.equal(playerTurnStarting(previous,relay),false);
  const myTurn = {...relay,round:{...relay.round,active:1}};
  assert.equal(playerTurnStarting(relay,myTurn),true);
  assert.equal(playerTurnStarting(myTurn,myTurn),false);
  assert.equal(playerTurnStarting(myTurn,{...myTurn,round:{...myTurn.round,active:2}}),true);
  assert.equal(playerTurnStarting(relay,{...myTurn,self:'c'}),false);
  assert.equal(playerTurnStarting(relay,{...myTurn,practice:true}),false);
});

test('读取往期期间可以退出，迟到的成功或失败响应均不会覆盖新画面', async () => {
  let overlay, resolve, reject;
  const messages = [];
  const menus = historyMenus({menu:(title,items,cancel) => overlay = {title,items,cancel},
    details:(title,lines,cancel) => overlay = {title,lines,cancel}, currentOverlay:() => overlay, tell:(m) => messages.push(m)});
  const close = () => { overlay = null; };
  const read = () => new Promise((yes,no) => { resolve = yes; reject = no; });
  const page = {rounds:[{number:1,round:{prompt:{title:'老街的早晨'}}}]};
  let pending = menus.past(read,close,'a');
  assert.equal(overlay.scorecard,true);
  overlay.cancel(); resolve(page); await pending;
  assert.equal(overlay,null);
  pending = menus.past(read,close,'a'); close(); reject(Error('读取超时')); await pending;
  assert.equal(overlay,null); assert.deepEqual(messages,[]);
  pending = menus.past(read,close,'a'); resolve(page); await pending;
  assert.equal(overlay.title,'房间往期'); assert.equal(overlay.scorecard,true);
  overlay.items[0][1]();
  assert.equal(overlay.title,'老街的早晨'); assert.equal(overlay.scorecard,true);
});

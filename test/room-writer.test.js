import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { GameError, Room } from '../room.js';
import { roomWriter } from '../room-writer.js';

async function until(check) {
  const deadline = Date.now() + 2500;
  while (!check() && Date.now() < deadline) await wait(10);
  assert.ok(check());
}

test('某个房间的磁盘暂时不可写时，其他房间照存，停笔后也会补存最新进度', async () => {
  const disk = new Map(), notices = [];
  let blocked = true;
  const writer = roomWriter((data) => {
    if (data.code === '甲' && blocked) throw Error('文件暂时忙');
    disk.set(data.code, data.position);
  }, (code, pending) => notices.push([code, pending]), () => {});
  writer.save({ code:'甲', position:2 }, true);
  writer.save({ code:'乙', position:3 }, true);
  await until(() => writer.waiting('甲') && disk.get('乙') === 3);
  assert.equal(writer.failures, 1);
  writer.save({ code:'甲', position:5 }, true);
  assert.equal(disk.has('甲'), false);
  blocked = false;
  await until(() => !writer.has('甲'));
  assert.equal(disk.get('甲'), 5);
  assert.equal(writer.failures, 0);
  assert.deepEqual(notices, [['甲', true], ['甲', false]]);
});

test('新身份与开局在成功落盘后才发给玩家，未归档的成绩在补存前可以重看', async (t) => {
  const saved = [];
  let blocked = true, room;
  const writer = roomWriter((data) => {
    if (blocked) throw Error('磁盘暂时忙');
    if (data.phase === 'results') data.historyLast = data.number;
    saved.push(structuredClone(data));
  }, (_code, pending) => room.storageStatus(pending), () => {});
  const create = () => Room.create('1234567890', {}, writer.save);
  const unavailable = (error) => error instanceof GameError && error.status === 503;
  assert.throws(create, unavailable);
  assert.equal(writer.has('1234567890'), false);
  blocked = false;
  const created = create();
  room = created.room;
  const host = created.member, revision = room.data.revision;
  blocked = true;
  assert.throws(() => room.add('乙', false), unavailable);
  assert.equal(room.data.revision, revision);
  assert.equal(room.data.members.length, 1);
  blocked = false;
  const peer = room.add('乙', false);
  const events = [];
  const close = [host, peer].map((m) => room.connect(m, (event) => events.push(event)));
  t.after(() => { blocked = false; close.forEach((stop) => stop()); clearTimeout(room.timer); });
  for (const m of [host, peer]) room.command(m, { type:'ready', value:true });
  blocked = true;
  assert.throws(() => room.command(host, { type:'start' }), unavailable);
  assert.equal(room.data.number, 0);
  assert.equal(room.data.round, null);
  assert.deepEqual(room.data.used, []);
  blocked = false;
  room.command(host, { type:'start' });
  const round = room.data.round;
  blocked = true;
  room.command(host, { type:'end-round', round:round.id }, round.startAt + 10);
  assert.equal(room.snapshot(host).storagePending, true);
  assert.throws(() => room.command(host, { type:'rematch' }), unavailable);
  assert.equal(room.data.round.id, round.id);
  assert.equal(room.data.phase, 'results');
  assert.equal(saved.at(-1).phase, 'countdown');
  blocked = false;
  await until(() => room.data.historyLast === 1);
  assert.equal(events.at(-1).state.historyLast, 1);
  assert.equal(events.at(-1).state.storagePending, undefined);
  assert.equal(saved.at(-1).phase, 'results');
  room.command(host, { type:'rematch' });
  assert.equal(saved.at(-1).phase, 'lobby');
});

test('关服会冲刷待写进度，磁盘持续故障时返回失败', async () => {
  let blocked = true, stored;
  const writer = roomWriter((data) => {
    if (blocked) throw Error('暂时不可写');
    stored = data.position;
  }, () => {}, () => {});
  writer.save({ code:'test', position:6 }, true);
  assert.equal(await writer.drain(20), false);
  assert.equal(writer.waiting('test'), true);
  blocked = false;
  assert.equal(await writer.drain(), true);
  assert.equal(stored, 6);
});

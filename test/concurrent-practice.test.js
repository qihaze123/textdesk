import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { makeBackup, parseBackup } from '../public/history.js';
import { Practice } from '../public/practice.js';
import { draftVersion, newPracticeId, practiceWrite } from '../public/practice-save.js';
import { fileHistory } from '../terminal/history-store.js';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'textdesk-writers-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  return {root, journal:fileHistory(root, 'test')};
}

function enter(game, text, now) {
  game.submit([{base:game.record.position, edit:game.record.edit + 1, text}], now);
}

test('同一份单练各自录入后，原链接和新链接各自保留进度、错字和结算', (t) => {
  const {journal} = workspace(t);
  const first = new Practice(journal), second = new Practice(journal), reader = new Practice(journal);
  first.start('hard');
  const text = [...first.prompt.text];
  enter(first, '龘', 1000);
  enter(first, text.slice(0, 2).join(''), 2000);
  const [seed] = journal.drafts();
  assert(second.resume(seed));
  assert(reader.resume(seed));
  reader.pause(2200);
  assert.equal(journal.drafts().length, 1);
  enter(first, text.slice(2, 4).join(''), 3000);
  enter(second, text.slice(2, 6).join(''), 3100);
  reader.pause(3200);
  assert.equal(first.id, seed.id);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(journal.drafts().map((d) => d.record.position).sort(), [4, 6]);
  const resumed = new Practice(journal);
  assert(resumed.resume(journal.drafts().find((d) => d.id === second.id)));
  first.finish(4000);
  enter(resumed, text.slice(6).join(''), 5000);
  reader.pause(5100);
  const rows = journal.list();
  assert.equal(rows.length, 2);
  assert.deepEqual(journal.drafts(), []);
  assert.equal(journal.rows([first.id])[0].status, 'stopped');
  assert.equal(journal.rows([second.id])[0].status, 'completed');
  for (const row of rows) {
    assert.equal(row.difficulty, 'hard');
    assert.equal(row.errors, 1);
    assert.equal(row.mistakes[0].char, text[0]);
  }
  assert(parseBackup(makeBackup(rows)).every((row) => !('editor' in row) && !('serial' in row)));
});

test('旧存档正常接续，延迟检查点及已导入结算的重试不会产生第二局', (t) => {
  const {journal} = workspace(t);
  const legacy = new Practice();
  legacy.start();
  enter(legacy, [...legacy.prompt.text][0], 1000);
  journal.saveDraft(legacy.draftAt(1100));
  const [seed] = journal.drafts();
  let last;
  const current = new Practice({savePractice(change) { last = change; return journal.savePractice(change); }});
  assert(current.resume(seed));
  current.beginInput(3000);
  current.pause(4000);
  assert.equal(journal.drafts()[0].elapsedMs, 1100);
  assert.equal(journal.drafts()[0].editor, undefined);
  enter(current, current.prompt.text.slice(1, 2), 6000);
  const checkpoint = last;
  current.finish(6500);
  assert.equal(journal.savePractice(checkpoint), seed.id);
  assert.equal(journal.savePractice(last), seed.id);
  assert.deepEqual(journal.drafts(), []);
  const [imported] = parseBackup(makeBackup(journal.list()));
  assert.deepEqual(practiceWrite(last, imported), {id:seed.id});
  assert.equal(journal.list().length, 1);
});

test('四个独立写入者在前任退出后同时恢复，每份进度都能重开', async (t) => {
  const {root, journal} = workspace(t);
  const first = new Practice(journal);
  first.start();
  enter(first, '龘', 1000);
  const [seed] = journal.drafts();
  const stopped = spawnSync(process.execPath, ['-e', '']);
  assert.equal(stopped.status, 0);
  writeFileSync(join(root, 'test.history', '.lock-practice'), JSON.stringify({pid:stopped.pid, token:randomUUID()}));
  const barrier = new SharedArrayBuffer(4);
  const program = `
    const {parentPort, workerData:d} = require('node:worker_threads');
    (async () => {
      const {fileHistory} = await import(d.module);
      const ready = new Int32Array(d.barrier);
      Atomics.add(ready, 0, 1);
      Atomics.notify(ready, 0);
      let count;
      while ((count = Atomics.load(ready, 0)) < d.count) {
        if (Atomics.wait(ready, 0, count, 5000) === 'timed-out') throw Error('写入者没有就绪');
      }
      parentPort.postMessage(fileHistory(d.root, 'test').savePractice(d.change));
    })().catch((error) => { throw error; });`;
  const count = 4;
  const ids = await Promise.all(Array.from({length:count}, (_, index) => new Promise((resolve, reject) => {
    const change = {origin:seed.id, editor:newPracticeId(), parent:draftVersion(seed), serial:1,
      value:{...seed, record:{...seed.record, position:index + 1, edit:2}, updatedAt:2000 + index}};
    const worker = new Worker(program, {eval:true, workerData:{barrier, count, change, root,
      module:new URL('../terminal/history-store.js', import.meta.url).href}});
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => { if (code) reject(Error('异常退出 ' + code)); });
  })));
  assert.equal(new Set(ids).size, count);
  assert(ids.includes(seed.id));
  assert.deepEqual(journal.drafts().map((d) => d.record.position).sort(), [1, 2, 3, 4]);
});

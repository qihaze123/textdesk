import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {makeBackup, portableDraft, readBackup} from '../public/history.js';
import {Practice} from '../public/practice.js';
import {fileHistory} from '../terminal/history-store.js';
import {transfer} from '../terminal/history-menu.js';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'textdesk-portable-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const source = fileHistory(root, 'source'), receiver = fileHistory(root, 'receiver');
  const game = new Practice(source);
  game.start('hard', {id:'review', title:'错字复练', text:'山海有归期。', reviewChars:['山'], reviewSource:'old-receipt', sources:[['山海经',123]]});
  game.submit([{base:0, edit:1, text:'错'}], 10);
  game.submit([{base:0, edit:2, text:'山'}], 110);
  game.pause(220);
  return {root, source, receiver, game, draft:source.drafts()[0]};
}

test('备份只带上屏进度和原题，校验整个文件后再写入，兼容只有结算记录的旧备份', (t) => {
  const {root, receiver, draft} = setup(t);
  const file = join(root, 'backup.json');
  const copy = {...draft, token:'secret-value', prompt:{...draft.prompt, unrelated:'secret-value'},
    record:{...draft.record, wrong:'secret-value', composing:'secret-value'}};
  const text = makeBackup([], [copy]);
  assert(!text.includes('secret-value') && !text.includes('editor') && !text.includes('serial'));
  assert.deepEqual(readBackup(makeBackup([])), {records:[], drafts:[]});
  const [portable] = readBackup(text).drafts;
  assert.deepEqual(portable.prompt, draft.prompt);
  assert.deepEqual(portable.record.mistakes, draft.record.mistakes);
  assert.equal(portable.elapsedMs, 210);
  for (const broken of [{updatedAt:9e15}, {record:{...portable.record, position:900}},
    {prompt:{...portable.prompt, text:'\x1b[2J'}}, {prompt:{...portable.prompt, sources:[['山海经',0]]}}]) {
    writeFileSync(file, JSON.stringify({...JSON.parse(text), drafts:[portable,{...portable,...broken}]}));
    assert.throws(() => transfer(receiver,'import',file), /待续单练/);
    assert.deepEqual(receiver.drafts(), []);
  }
});

test('接着打使用原来有效用时，源与目标各自结算后能合并两条独立战绩', (t) => {
  const {source, receiver, game, draft} = setup(t);
  assert.equal(source.restoreDraft(draft).status, 'existing');
  const copy = receiver.restoreDraft(draft);
  assert.notEqual(copy.id, draft.id);
  assert.deepEqual(receiver.restoreDraft(draft), {id:copy.id, status:'existing'});
  const next = new Practice(receiver);
  assert(next.resume(receiver.drafts()[0]));
  next.beginInput(100000);
  next.submit([{base:1, edit:3, text:'海有归期'}], 100100);
  assert.equal(receiver.list()[0].ms, 310);
  assert.equal(receiver.list()[0].errors, 1);
  assert.equal(receiver.list()[0].reviewSource, 'old-receipt');
  assert.equal(receiver.restoreDraft(draft).status, 'existing');
  assert.deepEqual(receiver.drafts(), []);
  game.finish(100200);
  assert.equal(receiver.add(source.list(), true), 1);
  assert.equal(receiver.list().length, 2);
});

test('更新未动过的接收进度，保留已分头打过的两局，写入中断后重试同一份', (t) => {
  const {root, receiver, game, source, draft} = setup(t);
  const first = receiver.restoreDraft(draft);
  const later = {...draft, elapsedMs:draft.elapsedMs + 15};
  assert.deepEqual(receiver.restoreDraft(later), {id:first.id, status:'updated'});
  game.submit([{base:1, edit:3, text:'海'}], 300);
  const checkpoint = source.drafts()[0];
  const mapping = join(root,'receiver.history','resume-map-' + draft.id + '.json');
  writeFileSync(mapping, JSON.stringify({id:first.id, edit:3}));
  assert.deepEqual(receiver.restoreDraft(checkpoint), {id:first.id, status:'updated'});
  const active = new Practice(receiver);
  active.resume(receiver.drafts()[0]);
  active.submit([{base:2, edit:20, text:'有归'}], 500);
  assert.equal(receiver.restoreDraft(checkpoint).status, 'existing');
  game.submit([{base:2, edit:4, text:'有'}], 600);
  const fork = receiver.restoreDraft(source.drafts()[0]);
  assert.notEqual(fork.id, first.id);
  assert.deepEqual(receiver.drafts().map((d) => d.record.position).sort(), [3,4]);
  assert.equal(receiver.restoreDraft(portableDraft(draft)).status, 'existing');
});

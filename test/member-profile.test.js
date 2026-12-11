import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { expireRoom, memberProfile } from '../terminal/member-profile.js';

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-member-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return dir;
}

test('同时打开的终端只改自己的房间身份和设置，旧连接不能清掉新身份', (t) => {
  const dir = directory(t);
  writeFileSync(join(dir, 'default.json'), JSON.stringify({nickname:'旧昵称', passes:{one:'first'}, custom:'保留'}));
  const first = memberProfile(dir,'default'), second = memberProfile(dir,'default');
  first.update((p) => { p.passes.two = 'second'; p.last = 'two'; p.inputMode = 'xiaohe'; });
  second.update((p) => { p.passes.three = 'third'; p.last = 'three'; });
  first.update((p) => { p.sound = true; });
  second.update((p) => { p.passes.one = 'new'; });
  first.update((p) => expireRoom(p, 'one', 'first'));
  assert.deepEqual(first.refresh(), {nickname:'旧昵称', passes:{one:'new',two:'second',three:'third'},
    custom:'保留', inputMode:'xiaohe', sound:true, last:'three'});
  second.update((p) => expireRoom(p, 'three', 'third'));
  assert.equal(first.refresh().last, undefined);
  assert.deepEqual(first.profile.passes, {one:'new',two:'second'});
});

test('多个终端分别保存未确认申请，恢复其一只移除对应申请', (t) => {
  const dir = directory(t), file = join(dir,'default.json');
  const first = memberProfile(dir,'default'), second = memberProfile(dir,'default');
  first.update((p) => { (p.entries ??= {}).one = {data:{nickname:'甲'}}; });
  second.update((p) => { p.entries.two = {data:{nickname:'乙'}}; });
  first.refresh();
  const good = readFileSync(file);
  writeFileSync(file,'{broken');
  assert.throws(() => first.update((p) => { delete p.entries.one; p.passes.room = '甲的身份'; }));
  writeFileSync(file,good);
  second.update((p) => { p.entries.three = {data:{nickname:'丙'}}; });
  first.update((p) => { p.sound = true; });
  assert.deepEqual(Object.keys(second.refresh().entries).sort(),['three','two']);
  assert.equal(second.profile.passes.room,'甲的身份');
});

test('损坏的旧配置原样保留，恢复后补写未存设置并保留其他终端的新身份', (t) => {
  const dir = directory(t), file = join(dir, 'default.json');
  const first = memberProfile(dir, 'default');
  first.update((p) => { p.passes.one = 'original'; p.last = 'one'; });
  writeFileSync(file, '{broken');
  assert.throws(() => first.update((p) => { p.passes.one = 'attempt'; p.passes.two = 'other'; p.sound = true; }));
  assert.equal(readFileSync(file, 'utf8'), '{broken');
  assert.match(first.warning, /当前终端/);
  assert.equal(first.refresh().passes.one, 'attempt');
  writeFileSync(file, JSON.stringify({passes:{one:'newer'}, last:'three', inputMode:'pinyin'}));
  assert.equal(first.refresh().passes.one, 'newer');
  first.update((p) => { p.nickname = '小宁'; });
  const restored = memberProfile(dir, 'default');
  assert.deepEqual(restored.profile, {passes:{one:'newer',two:'other'}, sound:true, nickname:'小宁', last:'three', inputMode:'pinyin'});
  assert.equal(first.warning, '');
});

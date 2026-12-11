import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { invitePath, inviteTarget, recentRooms, seatUnavailable, terminalInviteCommands, watchAvailability } from '../public/invite.js';
import { expireRoom, memberProfile } from '../terminal/member-profile.js';

const code = '0123456789';
const old = 'http://192.168.10.5:3000/r/' + code;
const named = 'https://type.example.test/r/' + code;

test('初次使用和已经安装的朋友都能把同一条房间命令粘回加入框', () => {
  for (const origin of ['http://192.168.5.3:3221','https://typing.example.test','http://[::1]:3210', new URL('https://例子.测试').origin]) {
    for (const watch of [false,true]) {
      const target = {origin, code, ...(watch && {watch})};
      const commands = terminalInviteCommands(target);
      for (const command of Object.values(commands)) assert.deepEqual(inviteTarget(command,'https://elsewhere.test'),target);
      assert.equal(commands.posix, 'npm install -g "' + origin + '/textdesk.tgz" && ' + commands.installed);
      assert.equal(commands.windows, 'cmd /d /c "npm install -g ' + origin + '/textdesk.tgz && textdesk join ' + origin + invitePath(target) + '"');
      for (const command of [commands.posix,commands.windows]) {
        assert.throws(() => inviteTarget(command.replace(origin, 'https://other.test')), /邀请链接/);
        assert.throws(() => inviteTarget(command + ' extra'), /邀请链接/);
      }
    }
  }
  for (const origin of ['file://localhost','http://name@example.test','https://a b','http://host/test','http://a&b']) {
    assert.equal(terminalInviteCommands({origin, code}),null);
  }
  assert.equal(terminalInviteCommands({origin:'http://localhost', code:'wrong'}),null);
});

test('地址栏复制的域名和 IP 沿用当前协议，大小写和观战标记在两端一致', () => {
  const mixed = 'ABCDEF1234';
  for (const [input, base, expected] of [
    ['type.example.test/R/' + mixed, 'https://example.test', 'https://type.example.test'],
    ['192.168.10.5:3000/r/' + mixed, 'http://localhost', 'http://192.168.10.5:3000'],
    ['[::1]:3000/r/' + mixed, 'http://localhost', 'http://[::1]:3000'],
    ['/R/' + mixed, 'https://type.example.test', 'https://type.example.test']
  ]) {
    const target = inviteTarget('textdesk join "' + input + '" --watch', base);
    assert.deepEqual(target, {origin:expected, code:mixed.toLowerCase(), watch:true});
    assert.equal(invitePath(target), '/r/abcdef1234?watch=1');
  }
});

test('同一房间的录入与查看身份独立保存，最近列表只展示最近一次选用的角色', () => {
  const viewer = named + '?watch=1';
  const links = [named, viewer, old, named + '?watch=1&token=other'];
  const visit = (link) => ({at:link === viewer ? 30 : 10});
  const recent = recentRooms(links, visit);
  assert.equal(recent.length, 2);
  assert.equal(recent[0].link, viewer);
  assert.equal(recent[0].watch, true);
  assert.equal(recentRooms(links, visit, named)[0].link, named);
});

test('房间人数和每个比赛阶段分别说明能否加入录入', () => {
  assert.equal(seatUnavailable({phase:'lobby',occupied:7}), '');
  assert.match(seatUnavailable({phase:'lobby',occupied:8}), /已坐满/);
  for (const phase of ['countdown', 'playing']) assert.match(seatUnavailable({phase,occupied:3}), /本局已开始/);
  assert.match(seatUnavailable({phase:'results',occupied:8}), /本局已结算/);
});

test('邀请连接恢复先读取当前人数，离开后忽略仍在途的旧房间回复', async () => {
  const full = {code,phase:'lobby',mode:'race',occupied:8,availability:'full'};
  const next = {...full,occupied:7,availability:'free'};
  const controller = new AbortController(), queries = [], observed = [];
  let interrupts = 0;
  await watchAvailability(full, {signal:controller.signal, async read(query) {
    queries.push(query);
    if (queries.length === 1) throw new Error('连接断开');
    return next;
  }, offline() { interrupts++; }, update(value) { observed.push(value.occupied); controller.abort(); }});
  assert.deepEqual(queries, ['?waitFor=full','']);
  assert.deepEqual(observed,[7]);
  assert.equal(interrupts,1);
  const exit = new AbortController();
  await watchAvailability(full,{signal:exit.signal, async read() { exit.abort(); return next; },
    update:assert.fail, offline:assert.fail});
});

test('手动重查兼容无等待版本的服务，退出会取消下一次定时读取', async () => {
  const previous = {code,phase:'playing',mode:'race',occupied:2};
  const abort = new AbortController(), queries = [];
  const result = watchAvailability(previous,{signal:abort.signal, refresh:true, async read(query) { queries.push(query); return {...previous}; },
    update() { queueMicrotask(() => abort.abort()); }, offline:assert.fail});
  await result;
  assert.deepEqual(queries,['']);
});

test('同一房间编号在不同服务独立列出，旧身份和无效地址按各自情况处理', () => {
  const saved = new Map([[named,{name:'夜班录入',at:30}]]);
  const list = recentRooms([old, named, old, named + '?token=invalid', 'broken', 'https://u:p@example.test/r/' + code],
    (key) => saved.get(key), old);
  assert.deepEqual(list.map((r) => [r.name, r.host, r.link]), [
    ['房间 ' + code, '192.168.10.5:3000', old], ['夜班录入', 'type.example.test', named]
  ]);
  assert.equal(recentRooms([old,named], (key) => saved.get(key))[0].link, named);
});

test('textdesk rooms 可离线列出旧房间并保留完整域名，失效身份只清理对应房名', (t) => {
  const root = mkdtempSync(join(tmpdir(),'textdesk-recent-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'default.json'), JSON.stringify({passes:{[old]:'a-private-pass',[named]:'b-private-pass'},
    last:named, visits:{[named]:{name:'夜班录入',at:30}}}));
  const command = fileURLToPath(new URL('../terminal.js',import.meta.url));
  const output = execFileSync(process.execPath, [command,'rooms'], {encoding:'utf8',env:{...process.env, TEXT_COLLAB_PROFILE_DIR:root}});
  assert(output.indexOf(named) < output.indexOf(old));
  assert(output.includes(named) && output.includes(old) && output.includes('夜班录入'));
  assert(!output.includes('private-pass'));
  const members = memberProfile(root,'default');
  members.update((p) => expireRoom(p, named, 'earlier'));
  assert(members.profile.visits[named]);
  members.update((p) => expireRoom(p, named, 'b-private-pass'));
  assert.equal(members.profile.visits[named], undefined);
  assert.equal(members.profile.passes[old], 'a-private-pass');
});

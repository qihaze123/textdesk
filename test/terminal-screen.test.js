import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { readTerminal } from '../terminal/input.js';
import { menuKeys, retainMenuChoices } from '../terminal/menu.js';
import { renderFrame } from '../terminal/render.js';
import { cells, screen } from '../terminal/screen.js';
import { arenaClock, lobbyAction, raceMemberStatus, relayMemberStatus, roomRoleLabel, submittedRaceStatus } from '../public/session-labels.js';

const text = '这一段正文用来验证长句换行时的输入位置始终稳定。'.repeat(4);

test('彩色中文、常用标点和轨道仍按列计宽，组合音标、旗帜和联结表情保持完整', () => {
  assert.equal(cells(''),0);
  assert.equal(cells('kd 2/2 · ━─'),11);
  assert.equal(cells('\x1b[38;5;33m开场！【甲】\x1b[0m'),12);
  assert.equal(cells('　㐀。…↑'),8);
  assert.equal(cells('拼e\u0301音'),5);
  assert.equal(cells('中🇨🇳👩🏽‍💻𠮷'),8);
  assert.equal(cells('甲\uFE00乙'),4);
});

test('分块粘贴长域名的首次入房命令完整送入地址栏，超长输入仍有上限', () => {
  const origin = 'https://' + Array(4).fill('a'.repeat(60)).join('.');
  const command = 'npm install -g "' + origin + '/textdesk.tgz" && textdesk join "' + origin + '/r/0123456789?watch=1"';
  const input = new PassThrough(), pastes = [];
  const close = readTerminal(input, (kind, value) => pastes.push([kind, value]));
  for (const paste of [command,'a'.repeat(2400)]) {
    input.write('\x1b[200~' + paste.slice(0, 510));
    input.write(paste.slice(510) + '\x1b[20');
    input.write('1~');
  }
  close();
  assert.deepEqual(pastes,[['paste',command],['paste','a'.repeat(2048)]]);
});

test('Esc 后立即上屏保留首个汉字，分块 UTF-8、方向键和粘贴仍可区分', () => {
  const input = new PassThrough(), events = [];
  const close = readTerminal(input, (key, value) => events.push(value === undefined ? key : [key,value]));
  input.write('\x1b开始工作');
  const rare = Buffer.from('\x1b𠮷');
  input.write(rare.subarray(0,3)); input.write(rare.subarray(3));
  input.write('\x1b[A\x1b[200~中文\x1b[201~\x1bx');
  close();
  assert.deepEqual(events,['escape',['text','开始工作'],'escape',['text','𠮷'],'up',['paste','中文']]);
});

test('大厅直接显示完整邀请地址，回车动作区分就绪、主持人开局和观众', () => {
  const host = {id:'host', name:'甲', seat:0, online:true, ready:false};
  const peer = {id:'peer', name:'乙', seat:1, online:true, ready:true};
  const watcher = {id:'viewer', name:'丙', seat:null, online:true};
  const state = {code:'abcdef1234', name:'同桌', host:host.id, self:host.id, phase:'lobby', mode:'race', members:[host,peer,watcher]};
  const invite = 'https://play.example.org:8443/r/' + state.code;
  const view = {state, invite, connected:true, scroll:0};
  let lines = screen(view, 88, 24).lines;
  assert(lines.some((line) => line.includes(invite)));
  assert(lines.some((line) => line.includes('回车就绪')));
  assert.equal(lobbyAction(state), 'ready');
  host.ready = true;
  assert.equal(lobbyAction(state), 'start');
  assert(screen(view, 88, 24).lines.some((line) => line.includes('回车开始')));
  peer.online = false;
  assert.equal(lobbyAction(state), null);
  state.self = watcher.id;
  assert.equal(lobbyAction(state), null);
  lines = screen(view, 30, 14).lines;
  const visible = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g,'').trim()).join('');
  assert(visible.includes(invite));
  assert(visible.includes('查看者'));
});

test('大厅最小尺寸也能看到自己的座位与就绪，翻看、换位和重连时同步更新', () => {
  const members = Array.from({length:8},(_,seat) => ({id:String(seat),name:'同桌'+seat,seat,ready:true,online:true}));
  const room = {code:'abcdef1234',self:'7',host:'0',phase:'lobby',mode:'race',members};
  const view = {state:room,connected:true,scroll:0,invite:'https://play.example.org/r/abcdef1234'};
  for (const offset of [0,2,50]) {
    view.scroll = offset;
    assert(screen(view,22,9).lines[2].includes('08号位 已就绪'));
  }
  members[7].seat = 3; members[3].seat = null;
  assert(screen(view,48,12).lines[2].includes('04号位 已就绪'));
  view.connected = false;
  assert(screen(view,22,9).lines[2].includes('04号位 重连中'));
  room.phase = 'playing';
  assert.equal(roomRoleLabel(room,members[7],true),'录入成员');
  room.phase = 'lobby'; members[7].seat = null;
  assert.equal(roomRoleLabel(room,members[7],true),'查看者');
});

function arena(mode = 'race', practice = false) {
  const record = { position: 0, player: 'me', startAt: 1000, doneAt: null };
  const members = [{ id: 'me', name: '录入者', online: true }, { id: 'other', name: '另一位成员', online: true }];
  return {
    connected: true, now: 1000, scroll: 0, selected: 'me', drafts: new Map(), typing: { position: 0 },
    state: {
      self: 'me', name: '输入区域', practice, phase: 'playing', members,
      round: {
        mode, active: 0, startAt: 1000, roster: ['me', 'other'],
        records: { me: record, other: { ...record, player: 'other' } },
        turns: [record, { ...record, player: 'other' }],
        prompt: { title: '正文示例', text, lines: [text, '下一段。'] }
      }
    }
  };
}

test('房间存盘故障会显示在终端，恢复后同一帧状态栏清空', () => {
  const view = arena();
  view.state.storagePending = true;
  assert(screen(view, 80, 24).lines.some((line) => line.includes('等待存盘')));
  delete view.state.storagePending;
  assert(!screen(view, 80, 24).lines.some((line) => line.includes('等待存盘')));
});

test('多人显示开场限时与剩余秒数，单练和无截止时间的旧存档显示用时', () => {
  const state = arena().state;
  state.round.endAt = 301000;
  state.phase = 'countdown';
  assert.equal(arenaClock(state,-1000),'限时 05:00');
  state.phase = 'playing';
  assert.equal(arenaClock(state,1001),'剩余 05:00');
  assert.equal(arenaClock(state,300999),'剩余 00:01');
  assert.equal(arenaClock(state,301020),'剩余 00:00');
  state.practice = true;
  assert.equal(arenaClock(state,4500),'00:03');
  state.round.startAt = null; state.round.elapsedMs = 5490;
  assert.equal(arenaClock(state,12000),'00:05');
  delete state.round.endAt; state.practice = false;
  assert.equal(arenaClock(state,12000),'00:05');
});

test('零字时区分待起笔、组字与打错，提交、离线及多人等待按实际成员呈现', () => {
  const view = arena(), {state} = view;
  const peer = state.members[1], record = state.round.records[peer.id];
  assert.equal(raceMemberStatus(state,peer),'待起笔');
  view.drafts.set(peer.id,{text:'kd'});
  assert(screen(view,110,34).lines.some((line) => line.includes('组字中') && line.includes('kd')));
  view.drafts.clear(); record.errors = 1;
  assert.equal(raceMemberStatus(state,peer),'已动笔');
  Object.assign(state.round.records.me,{doneAt:1800});
  assert.match(submittedRaceStatus(state),/等待 另一位成员 提交/);
  peer.online = false;
  assert.equal(raceMemberStatus(state,peer),'已离线');
  assert.match(submittedRaceStatus(state),/等待 另一位成员 重连/);
  const extra = {id:'third',name:'丙',online:true};
  state.members.push(extra,{id:'watch',name:'旁观',online:true});
  state.round.roster.push(extra.id); state.round.records.third = {position:0};
  assert.match(submittedRaceStatus(state),/等待 2 位成员提交，其中 1 位离线/);
  record.doneAt = 3000;
  assert.match(raceMemberStatus(state,peer),/^已提交/);
  assert.equal(submittedRaceStatus(state),'已提交 · 等待 丙 提交');
  const {round,members} = arena('relay').state;
  members[1].online = false;
  assert.equal(relayMemberStatus(round,members[1],0),'下一位 · 已离线');
  round.active = 1;
  assert.equal(relayMemberStatus(round,members[1],0),'等候重连');
});

test('单练、并行、接力的 TTY 光标跟随当前行和字列，有限窗口仍保留候选空间', () => {
  const activeStyle = '\x1b[1;4;97;48;5;25m';
  for (const [mode, practice] of [['race', true], ['race', false], ['relay', false]]) {
    for (const [columns, rows] of [[22, 9], [28, 10], [80, 25]]) {
      const view = arena(mode, practice);
      for (const position of [0, 4, 20, 38, Array.from(text).length - 3]) {
        view.typing.position = position;
        view.scroll = 200;
        const current = screen(view, columns, rows);
        const lineAbove = current.lines[current.cursor.row - 2];
        const marker = lineAbove.indexOf(activeStyle);
        assert(marker >= 0);
        const charColumn = cells(lineAbove.slice(0, marker)) + 1;
        assert.equal(current.cursor.column, Math.max(5, Math.min(columns - 3, charColumn)));
        assert.match(current.lines[current.cursor.row - 1], /› /);
        assert.equal(current.lines[current.cursor.row].trim(), '');
        assert(current.lines.length <= rows);
      }
    }
  }
});

test('当前字下一行显示双拼，候选之后接着显示正文，英文自动跳过', () => {
  const view = arena('race', true);
  view.state.round.prompt.text = '甲 USB 开始后继续录入。' + text;
  view.state.round.prompt.skipEnglish = true;
  view.typing.position = 1;
  view.composer = {mode:'xiaohe', code:'kdui', draft:"kd'ui", choices:['开始', '开市'], pages:1};
  const frame = screen(view, 42, 20);
  const {row, column} = frame.cursor;
  const lineAbove = frame.lines[row - 2];
  const marker = lineAbove.indexOf('\x1b[1;4;97;48;5;25m开');
  assert(marker >= 0);
  assert.equal(column, cells(lineAbove.slice(0, marker)) + 1 + cells(view.composer.draft));
  assert.match(frame.lines[row - 1], /kd'ui/);
  assert.match(frame.lines[row], /1 开始.*2 开市/);
  assert(frame.lines.slice(row + 1).join('').includes('长句'));
});

test('观众和未轮到的成员没有真实输入光标，仍能看到正文及组字', () => {
  for (const mode of ['race', 'relay']) {
    const view = arena(mode);
    view.state.self = mode === 'race' ? 'guest' : 'other';
    view.typing = null;
    view.drafts.set('me', { text: "kd'ui" });
    const frame = screen(view, 32, 9);
    assert.equal(frame.cursor, null);
    assert(frame.lines.some((line) => line.includes("kd'ui") && line.includes('录入者')));
    assert(!frame.lines.some((line) => line.includes('› ')));
  }
});

test('矮窗口可翻看所有成员，长昵称让出组字空间，清空草稿只影响其条目', () => {
  const view = arena();
  view.state.round.endAt = view.state.round.startAt + 300000;
  for (let i = 2; i < 8; i++) {
    const id = String(i);
    view.state.round.roster.push(id);
    view.state.round.records[id] = { position: 0 };
    view.state.members.push({ id, name: '成员' + i + '名字非常非常长还要继续显示', online: true });
  }
  view.drafts.set('7', { text: 'kd ui' });
  for (const [columns, rows] of [[48, 12], [52, 12], [60, 14]]) {
    view.scroll = 0;
    view.overlay = null;
    const start = screen(view, columns, rows);
    assert(start.cursor && start.scrollLimit > 0);
    view.overlay = { kind: 'progress' };
    const present = [];
    for (let i = 0; i <= screen(view, columns, rows).scrollLimit; i++) {
      view.scroll = i;
      const frame = screen(view, columns, rows);
      assert(frame.lines.some((line) => line.includes('剩余 05:00')));
      present.push(...frame.lines);
    }
    assert(present.some((line) => line.includes('成员7') && line.includes('kd ui')));
    assert.equal(screen(view, columns, rows).cursor, null);
  }
  view.drafts.clear();
  assert(!screen(view, 48, 12).lines.some((line) => line.includes('kd ui')));
  view.now += 1000;
  assert(screen(view, 48, 12).lines.some((line) => line.includes('剩余 04:59')));
});

test('同一个输入锚点的刷新只重画已变化的行，并恢复原光标', () => {
  const view = arena();
  const first = screen(view, 80, 25);
  const { row, column } = first.cursor;
  const paint = renderFrame(null, first);
  assert(paint.endsWith('\x1b[' + row + ';' + column + 'H\x1b[?25h'));
  assert.equal(renderFrame(first, screen(view, 80, 25)), '');
  view.now += 1000;
  const second = screen(view, 80, 25);
  const tick = renderFrame(first, second);
  assert(tick.startsWith('\x1b7') && tick.endsWith('\x1b8'));
  assert(!tick.includes('\x1b[' + row + ';'));
  assert(!tick.includes('\x1b[?25'));
  view.typing = null;
  assert(renderFrame(second, screen(view, 80, 25)).startsWith('\x1b[?25l'));
});
test('已打开菜单的快捷键固定到原操作，选中的位置消失时回车只返回', () => {
  const backLabel = '返回操作';
  const create = (labels, index = 0) => ({items:labels.map((label, i) => ({label,key:menuKeys[i]})), backLabel, index});
  const original = create(['第 3 位','第 4 位',backLabel], 1);
  const added = create(['第 2 位','第 3 位','第 4 位',backLabel]);
  assert.equal(retainMenuChoices(original, added),true);
  assert.deepEqual(added.items.map((item) => item.key),['4','1','2','3']);
  assert.equal(added.items[added.index].label,'第 4 位');
  const removed = create(['第 2 位',backLabel]);
  assert.equal(retainMenuChoices(added,removed),false);
  assert.equal(removed.items[removed.index].label,backLabel);
  assert(!removed.items.some((item) => item.key === '2'));
  const returned = create(['第 4 位','第 5 位',backLabel]);
  assert.equal(retainMenuChoices(removed,returned),true);
  assert.deepEqual(returned.items.map((item) => item.key),['2','5','3']);
  assert.equal(returned.items[returned.index].label,backLabel);
});

test('同名单练和变化的进度以局号保留快捷键，移除后原键不会打开另一局', () => {
  const menu = (rows) => ({index:0, backLabel:'返回', items:rows.map(([id, label], i) => ({id, label, key:menuKeys[i]}))});
  const old = menu([['a','同一篇 · 2/50'], ['b','同一篇 · 2/50'], [null,'返回']]);
  const next = menu([['b','同一篇 · 3/50'], ['a','同一篇 · 4/50'], [null,'返回']]);
  assert.equal(retainMenuChoices(old, next), true);
  assert.equal(next.items[next.index].id, 'a');
  assert.deepEqual(next.items.map((item) => item.key), ['2','1','3']);
  const last = menu([['b','同一篇 · 4/50'], [null,'返回']]);
  assert.equal(retainMenuChoices(next, last), false);
  assert.deepEqual(last.items.map((item) => item.key), ['2','3']);
  assert.equal(last.items[last.index].label, '返回');
});

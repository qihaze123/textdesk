import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Practice } from '../public/practice.js';
import { historyModes, historyPage, historyResults, makeBackup, newestFirst, parseBackup, performanceSummary, personalRecord, recoverPastPage, recoverRelayTime, resultMemberLabel, roomRecorder, trendLines } from '../public/history.js';
import { historyMenus } from '../terminal/history-menu.js';
import { clock, secondsLabel } from '../public/session-labels.js';
import { archivePage, archiveResult } from '../room-history.js';
import { fileHistory } from '../terminal/history-store.js';

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function complete() {
  const p = new Practice(); p.start('devil');
  p.beginInput(1000);
  p.submit([{ base:0, text:p.prompt.text, edit:1 }], 5000);
  return p.snapshot();
}

test('独立档案成绩单给出的查档命令能直接查到原局', (t) => {
  const dir = temporary(t), row = personalRecord(complete());
  fileHistory(dir,'evening').add([row]);
  const run = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('../terminal.js',import.meta.url)), ...args],
    {encoding:'utf8',env:{...process.env,TEXT_COLLAB_PROFILE_DIR:dir}});
  const receipt = run('--profile=evening','result',row.id);
  const command = receipt.match(/本档表现  textdesk (.+)/)[1].split(' ');
  assert.match(run(...command),/我的战绩 · 1 局/);
  assert.match(run('history'),/我的战绩 · 0 局/);
});
function roomResult(number) {
  const result = { ranking: [{ id: 'member', name:'小罗', place:1, full:true, count:5, total:5, value:60,
    errors:0, ms:5000, comment:'今天字字都对。', mainAward:{ label:'闪电手' } }], awards:[], ms:6000 };
  return { name:'档案室', code:'abcdef1234', phase:'results', number,
    members:[{ id:'member', token:'private-value' }], round:{ id:'round-' + number, mode:'race', difficulty:'easy',
      prompt:{ id:'m0', title:'测试材料', text:'完整题面不会随历史传输' }, startAt:1000, finishedAt:7000 + number, finishReason:'completed', result } };
}

test('同名成员的结算和奖项使用当局座位和本人身份，旧记录缺座位也能区分', () => {
  const ranking = [{id:'b', name:'小罗', seat:5}, {id:'a', name:'小罗', seat:0}, {id:'c', name:'阿梅'}];
  assert.equal(resultMemberLabel(ranking[0],ranking,'b'), '小罗 · 6 号位（你）');
  assert.equal(resultMemberLabel({id:'a', name:'小罗'},ranking,'b'), '小罗 · 1 号位');
  assert.equal(resultMemberLabel(ranking[2],ranking,'c'), '阿梅（你）');
  assert.equal(resultMemberLabel({name:'小罗'},ranking,'b'), '小罗');
  assert.equal(resultMemberLabel(ranking[0],ranking,'观众'), '小罗 · 6 号位');
  delete ranking[0].seat;
  assert.equal(resultMemberLabel(ranking[0],ranking), '小罗 · 成员 1');
});

test('用房间分段补全已有接力战绩，只接受同一次结算且能复算的旧用时，奖项原样保留', async (t) => {
  const page = {rounds:[{name:'接力',round:{id:'partial',mode:'relay',difficulty:'easy',finishedAt:90000,prompt:{title:'两棒'},
    result:{awards:[], ranking:[{id:'b', total:20, full:false, errors:1, comment:'另存的评语', status:'stopped',
      turns:[{status:'done',ms:4000,count:10},{status:'unfinished',ms:6000,count:4}]}]}}}]};
  const fresh = personalRecord(page.rounds[0],'b');
  const old = {...fresh, ms:4000,value:150,comment:'当时的评语',awards:['老奖项']};
  delete old.relayPartial;
  const journal = fileHistory(temporary(t),'legacy');
  journal.add([old]);
  assert.deepEqual(await recoverPastPage(page,'watch',journal,assert.fail),page);
  assert.deepEqual(journal.list(),[old]);
  await recoverPastPage(page,'b',journal,assert.fail);
  const expected = {...old, ms:10000,value:84,relayPartial:{ms:6000,count:4}};
  assert.deepEqual(journal.list(),[expected]);
  assert.deepEqual(journal.syncInventory(true).timed,[old.id]);
  assert.equal(journal.add([old,fresh]),0);
  assert.equal(recoverRelayTime({...old,ms:4500},fresh),null);
  assert.equal(recoverRelayTime({...old,endedAt:1},fresh),null);
  assert.deepEqual(parseBackup(makeBackup(journal.list())),[expected]);
  assert.throws(() => makeBackup([{...expected,relayPartial:{ms:12000,count:9}}]),/分段计时/);
});

test('同一篇续打保留位置、错误和有效用时，关机期间不计时', () => {
  let draft;
  const a = new Practice({ saveDraft: (data) => { draft = structuredClone(data); } });
  a.start('hard');
  a.submit([{ base:0, text:'龖', edit:1 }], 100);
  a.submit([{ base:0, text:a.prompt.text.slice(0, 5), edit:2 }], 160);
  a.pause(200);
  const b = new Practice(); assert(b.resume(draft));
  assert.equal(b.snapshot().round.id, a.id);
  assert.equal(b.snapshot().round.elapsedMs, 100);
  assert.equal(b.snapshot().typing.position, 5);
  b.submit([{ base:5, text:b.prompt.text.slice(5, 7), edit:3 }], 1e7);
  b.submit([{ base:7, text:b.prompt.text.slice(7), edit:4 }], 1e7 + 1300);
  assert.equal(b.result.ms, 1400);
  assert.equal(b.result.errors, 1);
  assert.equal(b.result.full, true);
  assert.equal(b.finishedAt, 1e7 + 1300);
  const oldId = b.id; b.start(); assert.notEqual(b.id, oldId);
});

test('单练原子存储在新进程可读，完成条目不会被旧草稿复活，配置相互隔离', (t) => {
  const dir = temporary(t);
  const journal = fileHistory(dir, 'a'), p = new Practice({ saveDraft:journal.saveDraft, saveResult:journal.finish });
  p.start(); p.submit([{ base:0, text:p.prompt.text.slice(0, 2), edit:1 }], 1000);
  const d = fileHistory(dir, 'a').drafts()[0];
  assert.equal(d.record.position, 2);
  p.submit([{ base:2, text:p.prompt.text.slice(2), edit:2 }], 2000);
  journal.saveDraft(d);
  assert.equal(journal.drafts().length, 0);
  assert.equal(fileHistory(dir, 'a').list()[0].comment, p.result.comment);
  assert.deepEqual(fileHistory(dir, 'b').list(), []);
});

test('1.5 最近结果重开迁移幂等，导入双方格式相同，备份只含成绩字段', (t) => {
  const p = complete();
  p.round.id = 'practice-1'; delete p.round.finishedAt;
  const journal = fileHistory(temporary(t), '迁移');
  const row = personalRecord(p);
  assert.deepEqual([journal.add([row]), journal.add([personalRecord(p)])], [1, 0]);
  const backup = makeBackup([{ ...row, token:'private-value' }]);
  assert(!backup.includes('private-value'));
  assert.deepEqual(parseBackup(backup), [row]);
  for (const patch of [{ id:'../pass' }, { status:'fake' }, { count:-1 }, { value:null }, { awards:['\u001b[2J'] }]) {
    const data = JSON.parse(backup); data.records.push({ ...row, ...patch });
    assert.throws(() => parseBackup(JSON.stringify(data)), /格式/);
  }
  assert.throws(() => parseBackup('{"format":"other"}'));
});

test('每档最近十局和个人最佳分别统计，超时、提前结束和不同玩法不抬高最佳', () => {
  const row = personalRecord(complete());
  const rows = Array.from({ length:12 }, (_, i) => ({ ...row, endedAt:i, id:'r' + i, value:10 + i }));
  rows.push({ ...row, endedAt:13, status:'timeout', value:999 }, { ...row, mode:'race', value:1000 }, { ...row, difficulty:'easy', value:1000 });
  const stats = performanceSummary(newestFirst(rows), 'solo', 'devil');
  assert.equal(stats.recent.length, 10); assert.equal(stats.total, 13); assert.equal(stats.best.value, 21);
  assert.equal(historyModes.review, '错字复练');
});

test('第二次同档计时完赛即比较显示字速，未完赛、零用时和其他玩法不混入', () => {
  const row = {mode:'solo', difficulty:'easy', status:'completed', count:60, ms:60000, value:60, endedAt:1};
  const current = {...row, endedAt:5, value:75.06};
  const attempts = [{...row, endedAt:8, status:'timeout'}, {...row, endedAt:7, mode:'relay'}, {...row, endedAt:6, ms:0},
    current, {...row, endedAt:4, difficulty:'devil'}, row];
  const pace = (rows) => performanceSummary(rows,'solo','easy').pace;
  assert.equal(pace(attempts), '最近两次同档完赛　60.0 → 75.1 字/分，每分钟快 15.1 字。');
  assert.match(pace([{...current,value:53},row]), /每分钟慢 7.0 字/);
  assert.match(pace([{...current,value:60.04},{...row,value:59.96}]), /字速持平/);
  assert.match(pace([row]), /再完成一局/);
  assert.match(pace([current,{...row,endedAt:5},row]), /同一时刻/);
  assert.match(pace([current,row,{...row}]), /同一时刻/);
});

test('完赛时钟和秒数统一舍入，临界值可以进到下一分钟，实时钟只显示已过去的整秒', () => {
  for (const [ms, display, seconds] of [[0,'00:00.0','0.0'],[1150,'00:01.2','1.2'],[1173,'00:01.2','1.2'],
    [59949,'00:59.9','59.9'],[59950,'01:00.0','60.0'],[600050,'10:00.1','600.1']]) {
    assert.equal(clock(ms,true),display);
    assert.equal(secondsLabel(ms),seconds);
  }
  assert.equal(clock(59999),'00:59');
});

test('题目、房间和编号跨档检索，速度对比始终使用两段同档原始样本', () => {
  const row = personalRecord(complete());
  const same = Array.from({length:20}, (_, i) => ({...row, id:'test-' + i, endedAt:200-i, title:i===18?'旧港船票':'公示',
    count:i===1 ? 30 : 60, ms:i===9 ? 0 : i<10 ? 30000 : 60000, status:i===8 ? 'timeout' : 'completed'}));
  const cross = {...same[0], id:'room-else', endedAt:300, title:'港务', mode:'race', room:'旧港夜班', difficulty:'medium'};
  const rows = [cross, ...same];
  assert.deepEqual(historyResults(rows, {query:'旧港'}).matches.map((r) => r.id), ['room-else','test-18']);
  assert.deepEqual(historyResults(rows, {query:' ＴＥＳＴ－１８ '}).matches, [same[18]]);
  const {matches,stats} = historyResults(rows, {mode:'solo', difficulty:'devil', query:'旧港'});
  assert.deepEqual(matches, [same[18]]);
  assert.deepEqual(stats.current, {size:10, measured:8, average:112.5});
  assert.deepEqual(stats.previous, {size:10, measured:10, average:60});
  assert.match(trendLines(stats).join(' '), /快 52.5 字/);
  assert.match(trendLines(performanceSummary(same.slice(0, 9),'solo','devil')).join(' '), /第 11 局/);
  const untimed = same.map((r) => ({...r, ms:0}));
  assert.match(trendLines(performanceSummary(untimed,'solo','devil')).join(' '), /需要有用时/);
  assert.deepEqual(historyResults(rows, {query:'[.*'}).matches, []);
  assert.equal(historyPage(same, 2).rows[0].id, 'test-10');
  assert.equal(historyPage(rows, 2, 'test-10').start, 11);
  assert.equal(historyPage(same, 99, 'missing').page, 2);
});

test('终端翻页复用本次查看的成绩，另一进程写入后可见且保留原页及所选局', (t) => {
  const dir = temporary(t), writer = fileHistory(dir,'p'), journal = fileHistory(dir,'p');
  const row = personalRecord(complete());
  writer.add(Array.from({length:22}, (_, i) => ({...row,title:'样本 ' + i,id:'sample-' + i,endedAt:100-i})));
  const originalList = journal.list;
  let reads=0, displayed, leaveDetails;
  journal.list = () => { reads++; return originalList(); };
  const menus = historyMenus({ journal, menu(title, entries) {
    displayed = {title, index:0, items:entries.map(([label,select]) => ({label,select}))}; return displayed;
  }, details(title, lines, cancel) { leaveDetails = cancel; } });
  const select = (label) => displayed.items.find((i) => i.label.includes(label)).select();
  menus.personal(()=>{});
  const archive = menus.records();
  menus.record(archive[0], ()=>{});
  assert.equal(menus.records(), archive);
  select('更早战绩'); select('样本 12 ·'); leaveDetails();
  assert.equal(reads,1); assert.match(displayed.items[displayed.index].label,/样本 12 ·/);
  writer.add([{...row,id:'another',endedAt:101,title:'另一端的新成绩'}]);
  assert.equal(menus.records()[0].id, 'another');
  select('样本 12 ·'); leaveDetails();
  assert.equal(reads,2); assert.match(displayed.title,/23 局/);
  assert.match(displayed.items.find((i) => i.label.includes('样本')).label,/样本 10 ·/);
  assert.match(displayed.items[displayed.index].label,/样本 12 ·/);
  select('刷新战绩'); assert.equal(reads,3);
});

test('归档跨页且不含成员凭据、输入缓存和题面正文，旧版第 N 局独立起算', async (t) => {
  const dir = temporary(t);
  let data;
  for (let i=39; i<=61; i++) {
    data = { ...roomResult(i), historyFirst:data?.historyFirst, historyLast:data?.historyLast };
    archiveResult(dir, data); archiveResult(dir, data);
  }
  const a = await archivePage(dir, data, Infinity), b = await archivePage(dir, data, a.nextBefore), c = await archivePage(dir, data, b.nextBefore);
  const all = [...a.rounds, ...b.rounds, ...c.rounds];
  assert.deepEqual(all.map((r) => r.number), Array.from({length:23}, (_, i) => 61-i));
  assert.equal(c.nextBefore, null);
  const bytes = readFileSync(join(dir, 'history', data.code, '39.json'), 'utf8');
  assert(!bytes.includes('private-value')); assert(!bytes.includes('完整题面'));
});

test('离线错过多页结算后补记，只记参与者；失败后重试及重复快照均不重记', async (t) => {
  const dir = temporary(t), journal = fileHistory(dir, 'viewer');
  let data;
  for (let i=1; i<=23; i++) {
    data = { ...roomResult(i), historyFirst:data?.historyFirst, historyLast:data?.historyLast };
    if (i===7) data.round.result.ranking[0].id='other';
    archiveResult(dir, data);
  }
  let fail=true, errors=0, reads=0;
  const state = { ...data, self:'member', phase:'lobby', round:null };
  const record = roomRecorder(journal, async (before) => {
    reads++;
    if(before===14 && fail) { fail=false; throw Error('暂时断开'); }
    return archivePage(dir,data,before);
  }, () => errors++);
  await record(state); assert.equal(errors,1); assert.equal(journal.cursor(state.code + '-member'),0);
  await record(state); assert.equal(journal.list().length,22);
  const count=reads; await record(state); assert.equal(reads,count);
  const watch=fileHistory(dir,'watch'); await roomRecorder(watch,(n)=>archivePage(dir,data,n),assert.fail)({ ...state,self:'spectator' });
  assert.equal(watch.list().length,0);
});

test('早期并行和接力的存档从原题补全字数与奖名，仍可与新版互导', async (t) => {
  const root = temporary(t);
  for (const mode of ['race', 'relay']) {
    const room = roomResult(mode === 'race' ? 1 : 2);
    const round = room.round, row = round.result.ranking[0];
    round.mode = mode;
    delete row.total; delete row.mainAward;
    round.result.awards = [{ kind:'lightning', id:row.id, name:row.name }];
    if (mode === 'race') round.prompt.text = '这篇正好五个字。';
    else { round.prompt.lines = ['校对。','再核一次。']; row.turns = [{index:0,count:2}, {index:1,count:3}]; }
    archiveResult(root, room);
    const [item] = (await archivePage(root, room, Infinity)).rounds;
    const entry = personalRecord(item, row.id);
    assert.equal(entry.total, mode === 'race' ? 7 : 6);
    assert.deepEqual(entry.awards, [mode === 'race' ? '优先提交' : '录入速率最高']);
    assert.deepEqual(parseBackup(makeBackup([entry])), [entry]);
  }
});

test('一条损坏的本机战绩不妨碍打开其他成绩，导入备份恢复原条目且保留损坏原件', (t) => {
  const dir = temporary(t), journal = fileHistory(dir, 'one');
  const a = personalRecord(complete()), b = personalRecord(complete());
  journal.add([a, b]);
  const dest = join(dir,'one.history','entry-' + a.id + '.json');
  writeFileSync(dest,'{"broken"');
  assert.deepEqual(journal.list().map((row) => row.id), [b.id]);
  assert.match(journal.warning, /1 个/);
  assert.equal(journal.add([a,b], true),1);
  assert.equal(journal.warning,'');
  assert.equal(journal.list().length, 2);
  const original = readdirSync(join(dir,'one.history')).find((name) => name.startsWith('.damaged-'));
  assert.equal(readFileSync(join(dir,'one.history',original),'utf8'),'{"broken"');
});

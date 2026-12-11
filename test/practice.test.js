import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { Practice } from '../public/practice.js';
import { chars, correctCount } from '../public/rules.js';
import { readTerminal } from '../terminal/input.js';
import { inviteTarget, serverOrigin } from '../terminal/room-client.js';

test('校时前后单练只累计实际运行的时间，暂停、接续和战绩日期各自准确', () => {
  let saved;
  const a = new Practice({saveDraft:(value) => { saved = value; }});
  a.start('easy',{id:'clock',title:'读时',text:'风雨无阻。'});
  a.submit([{base:0,edit:1,text:'风'}], {wall:10000,tick:40});
  const forward = {wall:3610320,tick:360};
  const display = a.snapshot(forward);
  assert.equal(display.serverNow - display.round.startAt,320);
  a.pause(forward);
  assert.equal(saved.updatedAt,3610320);
  assert.equal(saved.elapsedMs,320);
  assert(!Object.hasOwn(saved,'activeSince'));
  const b = new Practice();
  assert(b.resume(saved));
  b.beginInput({wall:20000,tick:5});
  b.submit([{base:1,edit:2,text:'雨无阻'}], {wall:12000,tick:205});
  const state = b.snapshot();
  assert.equal(state.round.result.ms,520);
  assert.equal(state.round.finishedAt,12000);
  assert.equal(state.round.startAt,11480);
  assert.equal(state.round.elapsedMs,520);
});

test('单人练习从第一次输入开始计时，直接重输保留错字计数，完赛后换题', () => {
  const practice = new Practice();
  practice.start();
  const original = practice.snapshot().round.prompt;
  const { text } = original;
  assert.equal(practice.snapshot().round.startAt, null);
  practice.submit([{ base: 0, text: '0', edit: 1 }], 1000);
  practice.submit([{ base: 0, text: '', edit: 2 }], 1500);
  assert.deepEqual(practice.snapshot().typing, { position: 0, mistake: true, edit: 1 });
  const part = chars(text).slice(0, 5).join('');
  practice.submit([{ base: 0, text: part, edit: 3 }], 2000);
  assert.deepEqual(practice.snapshot().typing, { position: 5, mistake: false, edit: 3 });
  practice.submit([{ base: 5, text: chars(text).slice(5).join(''), edit: 4 }], 4000);
  assert.equal(practice.snapshot().phase, 'results');
  const { comment, mistakes, ...result } = practice.snapshot().round.result;
  assert.equal(mistakes[0].char, chars(text)[0]);
  assert(typeof comment === 'string' && comment.length > 0);
  assert.deepEqual(result, {
    full: true, ms: 3000, count: correctCount(text), total: correctCount(text),
    value: correctCount(text) * 20, errors: 1
  });
  practice.start();
  assert.notEqual(practice.snapshot().round.prompt.id, original.id);
  practice.finish(5000);
  assert.equal(practice.snapshot().round.result.ms, 0);
  assert.equal(practice.snapshot().round.result.full, false);
});

test('按已保存的题目历史重开单练，满一轮后继续选题', () => {
  let saved = null;
  const history = { load: () => saved, save: (used) => { saved = JSON.parse(JSON.stringify(used)); } };
  const draw = () => {
    const practice = new Practice(history);
    practice.start();
    return practice.prompt.id;
  };
  const firstCycle = Array.from({ length: 24 }, draw);
  assert.equal(new Set(firstCycle).size, 24);
  const next = draw();
  assert.notEqual(next, firstCycle[0]);
  assert(!firstCycle.slice(-18).includes(next));
  assert.equal(saved.easy.length, 25);
});

test('终端区分分片到达的粘贴序列、中文上屏和退格', () => {
  const stdin = new PassThrough();
  const events = [];
  const stop = readTerminal(stdin, (...event) => events.push(event));
  stdin.write('\x1b[20');
  stdin.write('0~粘贴\x1b[2');
  stdin.write('01~');
  const committed = Buffer.from('练双拼');
  stdin.write(committed.subarray(0, 2));
  stdin.write(committed.subarray(2));
  stdin.write('\x7f');
  stdin.write('\x07');
  stop();
  assert.deepEqual(events, [
    ['paste', '粘贴'], ['text', '练双拼'], ['backspace'], ['menu']
  ]);
});

test('终端用办公术语展示历史录入记录', async () => {
  const { reportLines } = await import('../terminal/screen.js');
  const rows = reportLines({
    practice: false,
    name: '示例会话',
    round: { mode: 'race', finishReason: 'host', prompt: { title: '旧题名' },
      result: { ms: 4500, ranking: [], awards: [{ kind: 'lightning', name: '成员甲', reason: '最先冲线。' }] } }
  }).join('\n');
  assert.match(rows, /录入记录/);
  assert.match(rows, /并行录入/);
  assert.match(rows, /优先提交/);
  assert.doesNotMatch(rows, /冲线|旧题名/);
});


test('终端客户端可以在无交互终端的情况下显示启动帮助', () => {
  const cli = fileURLToPath(new URL('../terminal.js', import.meta.url));
  const help = execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.match(help, /文本协作台 · 终端版/);
  assert.match(help, /textdesk practice/);
});

test('完整邀请优先使用链接中的主机和端口，裸编号使用自己的服务', () => {
  const own = serverOrigin('http://192.168.50.179:3201');
  assert.deepEqual(inviteTarget('https://typing.example.test:8443/r/0123456789', own), {
    origin: 'https://typing.example.test:8443', code: '0123456789'
  });
  assert.deepEqual(inviteTarget('http://192.168.50.42:3202/r/0123456789', own), {
    origin: 'http://192.168.50.42:3202', code: '0123456789'
  });
  assert.deepEqual(inviteTarget('0123456789', own), { origin: own, code: '0123456789' });
  assert.throws(() => inviteTarget('https://u:p@remote.example/r/0123456789', own), /邀请链接/);
});

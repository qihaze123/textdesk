import assert from 'node:assert/strict';
import test from 'node:test';
import { performanceSummary, personalRecord, rateLabel, receiptId, receiptPath } from '../public/history.js';
import { Practice } from '../public/practice.js';

test('稳定战绩链接和旧单练链接指向同一编号，分享时使用实际主机地址', () => {
  const id = 'solo-' + 'a'.repeat(32);
  assert.equal(receiptId(id), id);
  assert.equal(receiptId('https://my.example.test:8443' + receiptPath(id)), id);
  assert.equal(receiptId('http://192.168.1.12/practice?difficulty=hard&run=' + id + '#result'), id);
  for (const v of ['https://my.example/r/abcd','file:///history?record=' + id,'https://my.example/history?record=../x',undefined]) assert.equal(receiptId(v),null);
});

test('第一组拼音计入单练用时，组字不计进度和差错，停留在后台不计时', () => {
  let saved;
  const p = new Practice({saveDraft:(d)=>{saved=d;}}); p.start();
  assert.equal(p.beginInput(500),true); assert.equal(p.beginInput(800),false);
  assert.deepEqual(p.snapshot().typing,{edit:0,position:0,mistake:false});
  p.pause(2000); assert.equal(saved.elapsedMs,1500); assert.equal(saved.record.edit,0);
  const next = new Practice(); assert(next.resume(saved)); assert.equal(next.beginInput(8000),true);
  next.submit([{base:0,edit:1,text:next.prompt.text}],9000);
  assert.equal(next.result.ms,2500); assert.equal(next.result.errors,0);
  assert(next.result.value>0);
});

test('未开始的同一篇可以恢复，一次上屏无时间样本时保留战绩并排除完赛最佳', () => {
  let draws=0, writes=0;
  const p=new Practice({save:()=>draws++,saveDraft:()=>writes++});p.start();
  const untouched=p.draftAt(500);
  p.pause(800);assert.equal(writes,0);
  const second=new Practice({save:()=>draws++});assert(second.resume(untouched));
  assert.equal(second.id,p.id);assert.equal(second.prompt.text,p.prompt.text);assert.equal(draws,1);
  second.submit([{base:0,edit:1,text:second.prompt.text}],5000);
  const row=personalRecord(second.snapshot());
  assert.equal(row.status,'completed');assert.equal(row.ms,0);assert.equal(rateLabel(row),'—');
  const result=performanceSummary([row],'solo','easy');
  assert.equal(result.total,1);assert.equal(result.best,null);assert.equal(result.average,null);
});

test('暂停时打开多层菜单只保存一次，恢复输入才累计新用时，确认结束沿用已练时间', () => {
  let writes = 0;
  const p = new Practice({saveDraft:()=>{ writes++; }});
  p.start(); assert.equal(p.pause(50),false);
  p.beginInput(100); p.submit([{base:0,edit:1,text:p.prompt.text[0]}],200);
  assert.equal(p.pause(250),true);
  const saved = writes;
  assert.equal(p.pause(20000),false); assert.equal(writes,saved);
  assert.equal(p.draftAt(30000).elapsedMs,150);
  p.beginInput(31000); p.submit([{base:1, edit:2, text:p.prompt.text[1]}],31200);
  assert.equal(p.pause(31300),true);
  p.finish(40000);
  assert.equal(p.result.ms,450); assert.equal(p.record.position,2); assert.equal(p.record.errors,0);
});

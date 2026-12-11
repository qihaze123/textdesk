import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { EditOutbox } from '../public/edit-outbox.js';
import { roomEditJournal } from '../public/room-edit-journal.js';
import { fileEditStore } from '../terminal/edit-store.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function snapshot(edit = 0, position = 0, round = 'round') {
  return { self:'me', phase:'playing', typing:{edit,position}, round:{id:round,mode:'race',records:{me:{doneAt:null}}} };
}
const item = (edit, base, text) => ({ edit, base, text });
async function until(predicate) {
  const deadline=Date.now()+2500;
  while (!predicate()) { assert(Date.now()<deadline,'pending edits did not settle'); await wait(10); }
}

test('丢请求和丢回执均用原编号补交，相邻提交不被重复计错，服务端确认前保留乐观位置', async (t) => {
  const ctl=new AbortController(); t.after(()=>ctl.abort());
  let calls=0,server=0,errors=0; const ids=[];
  const box=new EditOutbox({ signal:ctl.signal, send:async({edits})=>{
    calls++; ids.push(edits.map((e)=>e.edit));
    if(calls===1) throw new TypeError('掉线');
    for(const e of edits) if(e.edit>server){server=e.edit;if(e.text==='错')errors++;}
    if(calls===2) throw new TypeError('回执未达');
  }});
  box.update(snapshot()); box.add(item(1,0,'错'),0,true); box.add(item(2,0,'正'),1,false);
  assert.equal(box.position.position,1);
  await until(()=>box.current.pending.length===0);
  assert.deepEqual(ids,[[1],[1,2],[1,2]]);assert.equal(errors,1);assert.equal(server,2);
  box.update(snapshot(0,0)); assert.equal(box.position.position,1);
});

test('中断事件流后原轮次续传，接力换棒或进入新一轮后丢弃旧待发，关闭后没有重试', async () => {
  const ctl=new AbortController(), calls=[];
  let release;
  const box=new EditOutbox({signal:ctl.signal,send:(packet)=>{
    calls.push(packet);return new Promise((resolve)=>{release=resolve;});
  }});
  box.update(snapshot());box.add(item(1,0,'甲'),1,false);box.add(item(2,1,'乙'),2,false);
  box.pause();release();await wait(0);
  assert.equal(calls.length,1); assert.equal(box.current.pending[0].payload.edit,2);
  box.update(snapshot(1,1));assert.equal(calls.length,2);assert.equal(calls[1].edits[0].edit,2);
  box.update(snapshot(0,0,'next'));
  release();await wait(0);assert.equal(box.position.position,0);assert.equal(box.current.pending.length,0);
  box.add(item(10,0,'丙'),1,false);ctl.abort();release();await wait(0);assert.equal(box.current,null);
});

test('另一终端已提交另一位置时采用服务器位置，失败批次不会被投到新起点', async (t) => {
  const ctl=new AbortController();t.after(()=>ctl.abort());
  let release, conflicts=0;
  const box=new EditOutbox({signal:ctl.signal,send:()=>new Promise((res)=>{release=res;}),resync:()=>conflicts++});
  box.update(snapshot());box.add(item(5,0,'甲'),1,false);
  box.update(snapshot(4,3));assert.equal(conflicts,1);assert.equal(box.position.position,3);
  release();await wait(0);assert.equal(box.position.position,3);
  box.update(snapshot(6,3));assert.equal(box.position.edit,6);
});

function restartFixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'textdesk-pending-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const store = fileEditStore(dir);
  const state = snapshot();
  Object.assign(state, {code:'0123456789',number:1});
  state.round.prompt = {text:'晨风，吹过窗边。'};
  function open(send = () => new Promise(() => {}), origin = 'http://first.test', extra = {}) {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const journal = roomEditJournal(store,origin,assert.fail);
    return new EditOutbox({journal,signal:controller.signal,send,...extra});
  }
  return {state,store,open};
}

test('强退后从最后确认编号补交，已收到但丢回执的错字和标点进度不会再算一次', async (t) => {
  const {state,store,open} = restartFixture(t);
  const original = open();
  original.update(state);
  original.add(item(10,0,'晨错多余的后缀'),1,true);
  original.add(item(11,1,'风'),2,false);
  original.add(item(12,2,'吹'),4,false);
  assert.equal(store.keys().length,3);
  assert(!store.keys().map(store.read).join('').includes('多余'));
  assert(!store.keys().map(store.read).join('').includes(state.round.prompt.text));
  const other = open(assert.fail,'https://other.test');
  other.update(state);other.update({...state,self:'other',typing:undefined});
  assert.equal(store.keys().length,3);
  const saved = original.current.pending[0].after;
  const sent = [];
  let notices = 0;
  const restored = open(async (batch) => {sent.push(...batch.edits);},'http://first.test',{recovered:()=>notices++});
  restored.update({...state,typing:saved});
  assert.equal(restored.position.position,4);
  await until(() => !restored.current.pending.length);
  assert.deepEqual(sent.map((e) => [e.edit,e.parent,e.text]), [[11,10,'风'],[12,11,'吹']]);
  assert.equal(notices,1);
  assert.deepEqual(store.keys(),[]);
});

test('两个窗口回放同一批次时，一个窗口的迟到回执只删除它确认的输入', async (t) => {
  const {state,store,open} = restartFixture(t);
  let confirm;
  const first = open(() => new Promise((done) => {confirm = done;}));
  first.update(state);first.add(item(10,0,'晨'),1,false);
  const second = open();second.update(state);second.add(item(11,1,'风'),2,false);
  confirm();await until(() => !first.current.pending.length);
  assert.equal(store.keys().length,1);
  const last = open();last.update({...state,typing:first.position});
  assert.equal(last.position.position,2);
  assert.deepEqual(last.current.pending.map((e)=>e.payload.edit),[11]);
  last.update({...state,phase:'results'});
  assert.equal(store.keys().length,0);
});

test('另一窗口在相同位置先确认了差错，旧分支和过期棒次不会跟着提交', (t) => {
  const {state,store,open} = restartFixture(t);
  const first = open();first.update(state);
  first.add(item(10,0,'错'),0,true);first.add(item(12,0,'晨'),1,false);
  const different = {...state,typing:{edit:10,writer:'ffffffffffffffff',position:0,mistake:true}};
  const restored = open(assert.fail);restored.update(different);
  assert.equal(restored.current.pending.length,0);
  first.update(different);assert.equal(store.keys().length,0);
  state.round = {id:'relay',mode:'relay',prompt:{lines:['晨风','晨风']},active:0,
    turns:[{player:'me',doneAt:null},{player:'me',doneAt:null}]};
  const relay = open();relay.update(state);relay.add(item(15,0,'晨'),1,false);
  const later = open(assert.fail);later.update({...state,round:{...state.round,active:1}});
  assert.equal(later.position.position,0);assert.equal(store.keys().length,0);
});

test('暂存目录不可写仍然实时发送，限制存储提示只显示一次', async (t) => {
  const {state} = restartFixture(t);
  let warnings=0, submits=0;
  const journal=roomEditJournal({keys:()=>[], write(){throw Error('只读');}},'http://local.test',()=>warnings++);
  const controller=new AbortController();t.after(()=>controller.abort());
  const box=new EditOutbox({journal,signal:controller.signal,send:async()=>{submits++;}});
  box.update(state);box.add(item(1,0,'晨'),1,false);box.add(item(2,1,'风'),2,false);
  await until(()=>!box.current.pending.length);
  assert.equal(warnings,1);assert.equal(submits,2);
});

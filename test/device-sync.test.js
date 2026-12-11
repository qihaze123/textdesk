import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deviceHistory } from '../device-history.js';
import { DeviceSync, newHandoffs } from '../public/device-sync.js';
import { fileHistory } from '../terminal/history-store.js';
import { newPracticeId } from '../public/practice-save.js';

const row = (id) => ({ id, endedAt:100, mode:'solo', difficulty:'easy', title:'测试材料', room:'',
  status:'completed', count:10, total:10, ms:2000, errors:1, value:300, place:null, awards:['蜗牛奖'], comment:'慢慢来。',
  mistakes:[{char:'开',phrase:'开始工作',count:1}] });
async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(),'textdesk-linked-'));
  t.after(() => rm(path,{recursive:true,force:true}));
  return path;
}

test('配对只同步成绩，主动发出的单练在重启、重试、交错更新和移除后保持一致', async (t) => {
  const dir = await temporary(t);
  let service = deviceHistory(dir), lost = true;
  const request = async (origin, op, data, token) => {
    const result = await service(op, token && 'Bearer ' + token, data);
    if (op === 'send' && lost) { lost = false; throw Error('发送回执丢失'); }
    return result;
  };
  function client(name) {
    let link;
    return new DeviceSync({journal:fileHistory(dir,name), readLink:() => link, writeLink:(next) => { link = next; }, request});
  }
  const a = client('sender'), b = client('receiver'), separate = client('separate');
  const draft = {id:newPracticeId(), difficulty:'devil', number:1, revision:4, elapsedMs:300, updatedAt:400,
    prompt:{id:'sample', title:'山海', text:'山海仍在。'}, record:{position:1, edit:2, errors:1, mistake:true, wrong:'未上屏内容'}};
  a.journal.saveDraft(draft);
  const pair = await a.pair('http://room');
  const group = a.readLink().token.split('.')[0];
  await b.enroll(pair.origin,pair.code);
  await separate.enroll(pair.origin);
  await a.sync(); await b.sync();
  assert.deepEqual(await b.handoffs(), []);
  await assert.rejects(a.sendPractice(draft), /丢失/);
  const first = await a.sendPractice(draft);
  service = deviceHistory(dir);
  const [offer] = await b.handoffs();
  assert.deepEqual(offer, {...first,mine:false});
  assert.deepEqual(await separate.handoffs(), []);
  await assert.rejects(separate.receivePractice(draft.id), /已移除/);
  const received = await b.receivePractice(draft.id);
  assert.notEqual(received.id,draft.id);
  assert.equal(b.journal.drafts()[0].record.wrong,undefined);
  assert.equal((await b.receivePractice(draft.id)).status,'existing');
  assert.deepEqual(newHandoffs(await b.handoffs()),[]);
  assert.equal((await b.handoffs())[0].localId,received.id);
  const later = {...draft, record:{...draft.record, edit:3, position:2}};
  const newer = await a.sendPractice(later);
  assert.equal(newHandoffs(await b.handoffs()).length,1);
  assert.equal((await a.sendPractice(draft)).version,newer.version);
  await assert.rejects(b.withdrawPractice(offer), /已更新/);
  assert.equal((await b.receivePractice(draft.id)).status,'updated');
  assert.deepEqual(newHandoffs(await b.handoffs()),[]);
  assert.equal(b.journal.drafts()[0].record.position,2);
  assert.deepEqual(await b.sync(),{received:0, uploaded:0});
  await b.withdrawPractice(newer);
  assert.deepEqual(await a.handoffs(),[]);
  assert.equal(b.journal.drafts().length,1);
  await a.sendPractice(later);
  await a.leave();
  assert.equal((await b.handoffs()).length,1);
  await b.leave();
  await assert.rejects(readFile(join(dir,'device-history',group,'handoffs.json')), {code:'ENOENT'});
});

test('首次接收、再次发送和旧服务兼容，缺少本机存档的标记不能藏住远端进度', async (t) => {
  const root = await temporary(t), service = deviceHistory(root);
  let owner, receiver, replaceOnRead = false;
  const draft = {id:newPracticeId(), prompt:{title:'旧服务单练',text:'星月同辉'}, difficulty:'easy',
    number:1, revision:2, elapsedMs:90, updatedAt:100, record:{position:1,edit:1,mistake:false,errors:0}};
  const later = {...draft,record:{...draft.record,position:2,edit:2}};
  const request = async (origin,op,data,token) => {
    const result = await service(op,token && 'Bearer ' + token,data);
    if (op === 'receive') {
      if (replaceOnRead) {
        replaceOnRead = false;
        await service('send','Bearer ' + owner.token,{draft:later});
      }
      return {draft:result.draft}; // 1.35.0 reply
    }
    return result;
  };
  const a = new DeviceSync({journal:fileHistory(root,'a'),readLink:()=>owner,writeLink:(v)=>{owner=v;},request});
  const journal = fileHistory(root,'b');
  const b = new DeviceSync({journal,readLink:()=>receiver,writeLink:(v)=>{receiver=v;},request});
  const pair = await a.pair('http://room');
  await b.enroll(pair.origin,pair.code);
  const first = await a.sendPractice(draft);
  replaceOnRead = true;
  const saved = await b.receivePractice(draft.id,first.version);
  assert.equal(newHandoffs(await b.handoffs()).length,1);
  const newer = (await b.handoffs())[0];
  await b.receivePractice(draft.id,newer.version);
  assert.equal((await b.handoffs())[0].localId,saved.id);
  assert.equal(journal.drafts()[0].record.position,2);
  await rm(join(root,'b.history','draft-' + saved.id + '.json'));
  assert.equal(newHandoffs(await b.handoffs()).length,1);
  const mark = journal.markHandoff;
  journal.markHandoff = () => { throw Error('测试模拟写入中断'); };
  await assert.rejects(b.receivePractice(draft.id,newer.version), /已保存在本机/);
  assert.equal(journal.drafts().length,1);
  journal.markHandoff = mark;
  assert.equal((await b.receivePractice(draft.id,newer.version)).id,saved.id);
  assert.equal(journal.drafts().length,1);
});

test('待接列表有容量上限，已满时仍能更新同一局，发送损坏进度保留之前的内容', async (t) => {
  const root = await temporary(t), store = deviceHistory(root);
  const {token} = await store('start',null,{}), auth = 'Bearer ' + token;
  const draft = {id:newPracticeId(), prompt:{title:'小练习',text:'星光'}, difficulty:'easy', record:{position:1,mistake:false,errors:0,edit:1},
    number:1, revision:2, elapsedMs:50, updatedAt:200};
  for (let i=0; i<16; i++) await store('send',auth,{draft:i ? {...draft,id:newPracticeId()} : draft});
  await assert.rejects(store('send',auth,{draft:{...draft,id:newPracticeId()}}), /16 局/);
  const item = (await store('send',auth,{draft:{...draft,elapsedMs:75}})).item;
  await assert.rejects(store('send',auth,{draft:{...draft,record:{}}}), /待续单练/);
  assert.equal((await store('receive',auth,{id:draft.id})).draft.elapsedMs,75);
  await store('withdraw',auth,{id:draft.id,version:item.version});
  assert.equal((await store('handoffs',auth,{})).items.length,15);
});

test('原房补全的接力用时可修复已经配对的旧存档，掉响应和重启后仍只有一局', async (t) => {
  const dir = await temporary(t);
  let service = deviceHistory(dir), drop = false;
  const request = async (origin,op,data,token) => {
    const result = await service(op,token && 'Bearer ' + token,data);
    if (drop && op === 'push') { drop = false; throw Error('测试丢失回执'); }
    return result;
  };
  function client(name) {
    let link;
    return new DeviceSync({journal:fileHistory(dir,name),readLink:()=>link,writeLink:(next)=>{link=next;},request});
  }
  const a=client('a'), b=client('b'), old={...row('relay-test'),mode:'relay',status:'stopped',count:4,ms:0,value:0};
  const corrected = {...old,ms:10000,value:24,relayPartial:{ms:10000,count:4}};
  a.journal.add([old]);
  const invite=await a.pair('http://room'); await b.enroll(invite.origin,invite.code);
  await a.sync(); await b.sync(); await a.sync();
  assert.deepEqual(b.journal.list(),[old]);
  a.journal.add([{...corrected,comment:'另存的评语'}]); drop=true;
  await assert.rejects(a.sync(),/丢失回执/);
  service = deviceHistory(dir);
  await a.sync(); await b.sync(); await b.sync();
  assert.deepEqual(b.journal.list(),[corrected]);
  assert.deepEqual(a.journal.list(),[corrected]);
  assert.equal((await service('pull','Bearer '+a.readLink().token,{})).cursor,2);
  assert.deepEqual(await b.sync(),{received:0,uploaded:0});
});

test('配对码更换、过期、单次领取、分组和解除关联均由服务验证', async (t) => {
  const dir=await temporary(t); let now=1000;
  let service=deviceHistory(dir,()=>now);
  const owner=(await service('start',null,{})).token, auth='Bearer '+owner;
  const other=(await service('start',null,{})).token;
  const issue=()=>service('code',auth,{});
  const obsolete=await issue(), expired=await issue();
  await assert.rejects(service('join',null,{code:obsolete.code}), /配对码/);
  now=expired.until;
  await assert.rejects(service('join',null,{code:expired.code}), /配对码/);
  const current=await issue();
  const claims=await Promise.allSettled([1,2].map(()=>service('join',null,{code:current.code})));
  assert.equal(claims.filter((r)=>r.status==='fulfilled').length,1);
  const peer='Bearer '+claims.find((r)=>r.status==='fulfilled').value.token;
  await assert.rejects(service('push',auth,{rows:[row('good'),{id:'bad'}]}),/格式/);
  assert.equal((await service('pull',peer,{})).rows.length,0);
  const input={...row('good'),roomToken:'私有凭据',draft:'未上屏草稿'};
  await Promise.all([1,2].map(()=>service('push',auth,{rows:[input]})));
  assert.deepEqual((await service('pull',peer,{})).rows,[row('good')]);
  assert.deepEqual((await service('pull','Bearer '+other,{})).rows,[]);
  const group=join(dir,'device-history',owner.split('.')[0]);
  assert(!(await readFile(join(group,'devices.json'),'utf8')).includes(owner.split('.')[1]));
  service=deviceHistory(dir,()=>now);
  assert.deepEqual((await service('pull',peer,{})).rows,[row('good')]);
  await service('leave',auth,{});
  await assert.rejects(service('pull',auth,{}),/失效/);
  assert.deepEqual((await service('pull',peer,{})).rows,[row('good')]);
  await service('leave',peer,{});
  await assert.rejects(readdir(group),{code:'ENOENT'});
});

test('合并两台离线设备的多页战绩，失败重试无重复，稳定后只检查新增页', async (t) => {
  const dir=await temporary(t); let service=deviceHistory(dir), fail=false;
  const calls=[];
  const request=async (origin,op,data,token) => {
    calls.push(op);
    const result=await service(op,token?'Bearer '+token:null,data);
    if(op==='push' && fail) { fail=false; throw new Error('回执遗失'); }
    return result;
  };
  function client(name) {
    let link=null;
    return new DeviceSync({journal:fileHistory(dir,name),readLink:()=>link,writeLink:(v)=>{link=v;},request});
  }
  const a=client('A'),b=client('B');
  a.journal.add(Array.from({length:75},(_,i)=>row('a-'+i))); b.journal.add([row('b')]);
  assert.equal(await a.sync(),null); assert.equal(calls.length,0);
  const pair=await a.pair('http://test-room');
  fail=true; await assert.rejects(a.sync(),/回执/); await a.sync();
  await b.enroll(pair.origin,pair.code); assert.deepEqual(await b.sync(),{received:75,uploaded:1});
  assert.deepEqual(await a.sync(),{received:1,uploaded:0});
  assert.equal(a.journal.ids().length,76); assert.equal(b.journal.ids().length,76);
  calls.length=0; await a.sync(); assert.deepEqual(calls,['pull']);
  // Restore a backup that predates the last remote record. Local devices replenish it.
  const folder=join(dir,'device-history',a.readLink().token.split('.')[0]);
  const newest=(await readdir(folder)).filter((p)=>p.startsWith('0')).sort().at(-1);
  await rm(join(folder,newest)); service=deviceHistory(dir);
  assert.equal((await a.sync()).uploaded,1);
  await b.leave(); b.journal.add([row('b-offline')]);
  assert.equal(await b.sync(),null); assert.equal(b.journal.ids().length,77);
  assert.equal((await a.sync()).received,0);
});

test('同数量同末条的备份分歧会双向补齐，正常重启继续增量，旧终端可从零重放', async (t) => {
  const dir = await temporary(t), live = join(dir,'live'), backup = join(dir,'backup');
  let service = deviceHistory(live);
  const pulls = [];
  const request = async (origin, op, data, token) => {
    const result = await service(op,token && 'Bearer ' + token,data);
    if (op === 'pull') pulls.push({after:data.after, reset:Boolean(result.reset), count:result.rows.length});
    return result;
  };
  const links = new Map();
  const client = (name) => new DeviceSync({journal:fileHistory(dir,name),readLink:()=>links.get(name),
    writeLink:(v)=>links.set(name,v),request});
  let a = client('A');
  const b = client('B'), pair = await a.pair('http://local');
  await b.enroll(pair.origin,pair.code);
  a.journal.add([row('seed')]); await a.sync(); await b.sync();
  await cp(live,backup,{recursive:true});
  a.journal.add(['a','b','z'].map(row)); await a.sync(); await a.sync();
  service = deviceHistory(live); pulls.length = 0;
  assert.deepEqual(await a.sync(),{received:0, uploaded:0});
  assert.deepEqual(pulls,[{after:4,reset:false,count:0}]);
  service = deviceHistory(backup);
  b.journal.add(['c','d','z'].map(row)); await b.sync();
  pulls.length = 0;
  assert.deepEqual(await a.sync(),{received:2,uploaded:2});
  assert.equal(pulls[0].reset,true);
  assert.deepEqual(a.journal.ids().sort(),['a','b','c','d','seed','z']);
  a = client('A'); await a.sync(); await b.sync();
  assert.deepEqual(b.journal.ids().sort(),a.journal.ids().sort());
  const auth = 'Bearer ' + a.readLink().token;
  assert.equal((await service('pull',auth,{after:4})).reset,true);
  assert.equal((await service('pull',auth,{after:0})).rows.length,6);
  assert.equal((await service('pull',auth,{after:6})).rows.length,0);
});

test('上传后尚未拉回回执就恢复空备份，下一次同步仍会补传', async (t) => {
  const dir = await temporary(t), live = join(dir,'live'), backup = join(dir,'backup');
  let service = deviceHistory(live), link;
  const a = new DeviceSync({journal:fileHistory(dir,'a'),readLink:()=>link,writeLink:(v)=>{link=v;},
    request:(origin,op,data,token)=>service(op,token && 'Bearer ' + token,data)});
  await a.pair('http://local'); await cp(live,backup,{recursive:true});
  a.journal.add([row('kept')]); assert.equal((await a.sync()).uploaded,1);
  service = deviceHistory(backup);
  assert.equal((await a.sync()).uploaded,1);
  assert.deepEqual((await service('pull','Bearer ' + link.token,{})).rows,[row('kept')]);
});

test('旧服务只有数字页码，手动同步能在自动检查同时进行时重新核对旧记录', async (t) => {
  const journal = fileHistory(await temporary(t),'local'), link = {origin:'http://old',token:'group.token'};
  let remote = [row('a')], held, entered;
  const request = async (origin,op,data) => {
    if (op === 'pull') {
      if (held) { const gate = held; held = null; entered(); await gate; }
      return {cursor:remote.length, rows:remote.slice(data.after), more:false};
    }
    if (op === 'missing') return {missing:data.ids.filter((id)=>!remote.some((r)=>r.id===id))};
    const missing = data.rows.filter((r)=>!remote.some((item)=>item.id===r.id));
    remote.push(...missing);
    return {added:missing.length};
  };
  const a = new DeviceSync({journal, readLink:()=>link, request});
  await a.sync(); remote = [row('b')];
  let resume;
  const started = new Promise((resolve)=>{entered=resolve;});
  held = new Promise((resolve)=>{resume=resolve;});
  const auto = a.sync(); await started;
  const manual = a.sync({verifyLegacy:true}); resume(); await auto;
  assert.deepEqual(await manual,{received:1,uploaded:1});
  assert.deepEqual(remote.map((r)=>r.id).sort(),['a','b']);
  remote = [row('c'),row('b')];
  const restarted = new DeviceSync({journal,readLink:()=>link,request});
  assert.deepEqual(await restarted.sync(),{received:1,uploaded:1});
});

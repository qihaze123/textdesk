import assert from 'node:assert/strict';
import test from 'node:test';
import {browserEntryRequests, entryPrefix, newEntry} from '../public/entry-request.js';

const origin = 'http://127.0.0.1:3000', code = '0123456789';
function store() {
  const values = new Map();
  return {
    readable:() => true, keys:() => [...values.keys()], getItem:(k) => values.get(k) ?? null,
    setItem:(k,v) => values.set(k,v), removeItem:(k) => values.delete(k)
  };
}

test('关闭标签仍可找回，同名玩家在不同窗口各有申请，另一个窗口完成后清理旧标签', () => {
  const device = store(), tab = store();
  const first = browserEntryRequests(tab,device,origin), second = browserEntryRequests(store(),device,origin);
  const a = newEntry(origin,code,{nickname:'同名'}), b = newEntry(origin,code,{nickname:'同名'});
  assert.notEqual(a.key,b.key);
  assert.deepEqual(first.save(a),{deviceSaved:true,tabSaved:true});
  second.save(b);
  assert.equal(first.list().filter((e) => e.ownTab)[0].key,a.key);
  assert.equal(second.list().filter((e) => e.ownTab)[0].key,b.key);
  const reopened = browserEntryRequests(store(),device,origin);
  assert.equal(reopened.list().length,2);
  assert(reopened.list().every((e) => !e.ownTab));
  reopened.confirmed(a.key,true,true);
  assert.deepEqual(first.list().map((e) => e.key),[b.key]);
  assert.equal(tab.getItem(entryPrefix+a.key),null);
  assert.equal(second.list()[0].ownTab,true);
});

test('兼容只存在旧标签中的申请，错误数据和其他服务的申请不会混入', () => {
  const device = store(), tab = store(), e = newEntry(origin,null,{nickname:'早期房主'});
  tab.setItem(entryPrefix+e.key, JSON.stringify(e));
  tab.setItem(entryPrefix+'broken','{');
  const other = newEntry('https://another.example',code,{nickname:'另一个服务'});
  device.setItem(entryPrefix+other.key,JSON.stringify(other));
  const previous = browserEntryRequests(tab,device,origin);
  assert.deepEqual(previous.list().map((row) => [row.key,row.ownTab]),[[e.key,true]]);
  const reopened = browserEntryRequests(store(),device,origin);
  assert.deepEqual(reopened.list().map((row) => [row.key,row.ownTab]),[[e.key,false]]);
  reopened.remove(e.key);
  assert.deepEqual(previous.list(),[]);
});

test('设备身份存储暂时失败时保留找回凭据，只有标签存储可用时可以在原标签继续', () => {
  const device = store(), tab = store(), e = newEntry(origin,code,{nickname:'成员'});
  const first = browserEntryRequests(tab,device,origin);
  first.save(e); first.confirmed(e.key,true,false);
  assert.equal(browserEntryRequests(store(),device,origin).list().length,1);
  device.readable = () => false;
  device.removeItem(entryPrefix+e.key);
  assert.equal(first.list().length,1);
  const blockedDevice = store();
  const fallback = blockedDevice.setItem;
  blockedDevice.setItem = (k,v) => { fallback(k,v); throw Error('设备存储不可写'); };
  const local = browserEntryRequests(store(),blockedDevice,origin);
  assert.deepEqual(local.save(e),{tabSaved:true,deviceSaved:false});
  assert.equal(local.list()[0].ownTab,true);
  local.confirmed(e.key,true,false);
  assert.deepEqual(local.list(),[]);
});

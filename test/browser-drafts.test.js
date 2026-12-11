import assert from 'node:assert/strict';
import test from 'node:test';

test('首页与战绩页只读取变化的草稿，整站清空后移除入口', {timeout:3000}, async (t) => {
  const page = new EventTarget();
  const reads = [];
  const data = Object.create(null);
  Object.defineProperties(data, {
    getItem:{value:(key) => { reads.push(key); return data[key] ?? null; }},
    setItem:{value:(key, value) => { data[key] = value; }},
    removeItem:{value:(key) => { delete data[key]; }}
  });
  page.localStorage = data;
  globalThis.window = page;
  t.after(() => { delete globalThis.window; });
  const {deviceStore, watchDrafts} = await import('../public/browser-history.js');
  const controller = new AbortController();
  t.after(() => controller.abort());
  const first = 'solo-' + '1'.repeat(32), second = 'solo-' + '2'.repeat(32);
  const key = (id) => 'textdesk:draft:' + id;
  const value = (id, position) => JSON.stringify({id, prompt:{title:'测试', text:'练习文本'},
    record:{position, edit:1, errors:0}, elapsedMs:1, number:1, revision:1, updatedAt:1});
  deviceStore.setItem(key(first), value(first, 1));
  deviceStore.setItem(key(second), value(second, 1));
  let view, notify;
  watchDrafts((current) => { view = new Map(current); notify?.(); }, controller.signal);
  assert.equal(view.size, 2);
  reads.length = 0;
  const updated = new Promise((done) => { notify = done; });
  data.setItem(key(first), value(first, 2));
  const storage = (key) => page.dispatchEvent(Object.assign(new Event('storage'), {key, storageArea:data}));
  storage(key(first));
  storage(key(first));
  await updated;
  assert.equal(view.get(first).record.position, 2);
  assert.deepEqual(reads.filter((k) => k.startsWith('textdesk:draft:')), [key(first)]);
  const emptied = new Promise((done) => { notify = done; });
  delete data[key(first)];
  delete data[key(second)];
  storage(null);
  await emptied;
  assert.equal(view.size, 0);
});

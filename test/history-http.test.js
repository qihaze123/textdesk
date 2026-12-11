import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Room } from '../room.js';
import { newEntry } from '../public/entry-request.js';
import { releaseBytes } from '../terminal/update.js';

async function start(dir, entry = fileURLToPath(new URL('../server.js', import.meta.url)), releaseDir = '') {
  const proc = spawn(process.execPath, [entry], {
    env: { ...process.env, HOST:'127.0.0.1', PORT:'0', DATA_DIR:dir, TEXTDESK_RELEASE_DIR:releaseDir,
      TEXTDESK_ARCHIVE_DIR:join(dir,'terminal'),
      TEXTDESK_SERVICE_ID:'', TEXTDESK_SERVICE_STATE:'' }, stdio:['ignore','pipe','pipe']
  });
  const origin = await new Promise((resolve, reject) => {
    proc.once('error', reject);
    let errors = '';
    proc.stderr.on('data', (chunk) => { errors += chunk; });
    proc.once('exit', () => reject(new Error(errors || '服务未能启动')));
    proc.stdout.on('data', (chunk) => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk);
      if (url) resolve(url[0]);
    });
  });
  return { origin, async stop() {
    if (proc.exitCode !== null || proc.signalCode) return;
    const done = once(proc, 'exit'); proc.kill('SIGTERM'); await done;
  } };
}

test('同一个游戏端口提供签名清单、首次安装包和开房接口', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-unified-'));
  const source = join(dir,'app');
  const releases = join(dir,'releases');
  const archives = join(releases,'public','terminal');
  await mkdir(archives,{recursive:true});
  const pkg = JSON.parse(readFileSync(new URL('../package.json',import.meta.url)));
  await Promise.all(pkg.files.map((path) => cp(new URL('../'+path, import.meta.url),join(source,path),{recursive:true})));
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  pkg.textdeskUpdate.publicKey = publicKey.export({type:'spki',format:'pem'});
  writeFileSync(join(source,'package.json'),JSON.stringify(pkg));
  const body = Buffer.from('test terminal archive');
  const release = {name:pkg.name, version:pkg.version, size:body.length, sha256:createHash('sha256').update(body).digest('hex')};
  release.signature = sign(null,releaseBytes(release),privateKey).toString('base64');
  const file = release.name + '-' + release.version + '.tgz';
  writeFileSync(join(archives,file),body);
  writeFileSync(join(releases,'public','latest.json'),JSON.stringify(release));
  let server;
  t.after(async () => { await server?.stop(); rmSync(dir,{recursive:true,force:true}); });
  server = await start(join(dir,'rooms'), join(source,'server.js'), releases);
  const request = (path, options) => fetch(server.origin+path,options);
  assert.equal((await request('/')).status, 200);
  assert.deepEqual(await (await request('/latest.json')).json(), release);
  const installer = await request('/textdesk.tgz',{method:'HEAD',redirect:'manual'});
  const path = installer.headers.get('location');
  assert.equal(path, '/terminal/'+file);
  const download = await request(path);
  assert.match(download.headers.get('cache-control'),/immutable/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),body);
  const created = await request('/api/rooms',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(created.status,201);
  const {code} = await created.json();
  assert.equal((await request('/r/'+code)).status,200);
  writeFileSync(join(releases,'public','latest.json'),JSON.stringify({...release,version:'9.9.9'}));
  assert.equal((await request('/latest.json')).status,503);
});

test('开房和入座回包丢失时，并发重试、房间已开局和重启后均恢复原身份', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-entry-retry-'));
  const attempt = () => newEntry('http://localhost', null, {nickname:'甲'}).key;
  const createKey = attempt(), joinKey = attempt();
  const hash = (s) => createHash('sha256').update(s).digest('hex');
  const collision = hash(hash('create:' + createKey) + ':0').slice(0, 10);
  const earlier = Room.create(collision, {nickname:'既有房主'}, () => {}).room.data;
  writeFileSync(join(dir,collision + '.json'), JSON.stringify(earlier));
  let server = await start(dir);
  const streams = new AbortController();
  const readers = [];
  t.after(async () => { streams.abort(); await server.stop(); rmSync(dir, {recursive:true, force:true}); });
  const send = (path, data, method = 'PUT', token) => fetch(server.origin + path, {method,
    headers:{'Content-Type':'application/json', ...(token && {Authorization:'Bearer ' + token})}, body:JSON.stringify(data)});
  const created = await Promise.all([1,2].map(() => send('/api/rooms',{attempt:createKey, nickname:'房主'})));
  assert.deepEqual(created.map((r) => r.status).sort(), [200,201]);
  const [host, sameHost] = await Promise.all(created.map((r) => r.json()));
  assert.deepEqual(sameHost, host);
  assert.notEqual(host.code, collision);
  assert.equal(JSON.parse(readFileSync(join(dir,collision + '.json'))).members[0].token,earlier.members[0].token);
  const path = '/api/rooms/' + host.code, guest = {attempt:joinKey, nickname:'朋友', requireSeat:true};
  assert.equal((await send(path+'/join',{attempt:'invalid'})).status,400);
  const joined = await Promise.all([1,2].map(() => send(path+'/join',guest)));
  assert.deepEqual(joined.map((r) => r.status).sort(), [200,201]);
  const [peer, samePeer] = await Promise.all(joined.map((r) => r.json()));
  assert.deepEqual(samePeer, peer);
  assert.equal((await send(path+'/join',{...guest, watch:true})).status,409);
  for (const {token} of [host,peer]) {
    const stream = await fetch(server.origin+path+'/events?v=2',{headers:{Authorization:'Bearer '+token}, signal:streams.signal});
    assert.equal(stream.status,200);
    const reader = stream.body.getReader();
    readers.push(reader);
    assert.equal((await reader.read()).done, false);
    assert.equal((await send(path+'/actions',{type:'ready',value:true},'POST',token)).status,200);
  }
  const started = await send(path+'/actions',{type:'start'},'POST',host.token);
  const response = await started.json();
  assert.equal(started.status,200,response.error);
  const state = response.state;
  assert.equal(state.phase,'countdown');
  assert.equal(state.members.length,2);
  assert(!JSON.stringify(state).includes('entryRequest'));
  assert(!JSON.stringify(state).includes('creationRequest'));
  const stored = readFileSync(join(dir,host.code+'.json'),'utf8');
  assert(!stored.includes(createKey) && !stored.includes(joinKey));
  streams.abort();
  await Promise.allSettled(readers.map((reader) => reader.cancel()));
  await server.stop();
  server = await start(dir);
  assert.deepEqual(await (await send('/api/rooms',{attempt:createKey})).json(),host);
  assert.deepEqual(await (await send(path+'/join',guest)).json(),peer);
  assert.equal((await send(path+'/join',{...guest, attempt:attempt()})).status,409);
  assert.equal((await (await fetch(server.origin+path)).json()).occupied,2);
  const separate = await (await send('/api/rooms',{attempt:attempt(),nickname:'房主'})).json();
  assert.notEqual(separate.code, host.code);
});

test('服务清理离线观众后，旧申请不会在该房间重新生成身份', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-retired-'));
  const code = '0123456789', key = newEntry('http://localhost',code,{nickname:'观众'}).key;
  const digest = createHash('sha256').update('join:' + code + ':' + key).digest('hex');
  const {room} = Room.create(code, {}, () => {});
  room.add('离线观众',true,false,digest).offlineAt = 1;
  for (let i = 0; i < 31; i++) room.add('另一位观众', true);
  assert.deepEqual(room.data.entryLedger.retired,[digest]);
  writeFileSync(join(dir,code + '.json'), JSON.stringify(room.data));
  const server = await start(dir);
  t.after(async () => { await server.stop(); rmSync(dir, {recursive:true,force:true}); });
  const put = (attempt, generation) => fetch(server.origin+'/api/rooms/'+code+'/join', {method:'PUT',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({attempt,generation,watch:true})});
  assert.equal((await put(key,0)).status,410);
  assert.equal((await put('0'.repeat(64),23)).status,410);
  assert.equal(JSON.parse(readFileSync(join(dir,code+'.json'))).members.length,32);
});

test('抢最后一个空位时只给一人座位，其他来客可选择查看或在空位开放后入座', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-seat-'));
  const server = await start(dir);
  t.after(async () => { await server.stop(); rmSync(dir, {recursive:true, force:true}); });
  const post = (path, data, token) => fetch(server.origin + path, {
    method:'POST', headers:{'Content-Type':'application/json', ...(token && {Authorization:'Bearer ' + token})},
    body:JSON.stringify(data)
  });
  const owner = await (await post('/api/rooms', {nickname:'房主'})).json();
  const path = '/api/rooms/' + owner.code;
  const web = await fetch(server.origin + '/R/' + owner.code.toUpperCase(), {redirect:'manual'});
  assert.equal(web.status, 200);
  assert.match(web.headers.get('content-type'), /text\/html/);
  for (let i = 0; i < 6; i++) assert.equal((await post(path + '/join', {requireSeat:true})).status, 201);
  const last = await Promise.all(['甲','乙'].map((nickname) => post(path + '/join', {nickname,requireSeat:true})));
  assert.deepEqual(last.map((r) => r.status).sort(), [201,409]);
  assert.match((await last.find((r) => r.status === 409).json()).error, /已坐满/);
  const members = () => JSON.parse(readFileSync(join(dir, owner.code + '.json'))).members;
  assert.equal(members().length, 8);
  const watch = await (await post(path + '/join', {watch:true})).json();
  const legacy = await (await post(path + '/join', {})).json();
  for (const guest of [watch,legacy]) assert.equal(members().find((m) => m.token === guest.token).seat, null);
  assert.equal((await post(path + '/actions', {type:'release-offline'}, owner.token)).status, 200);
  const player = await (await post(path + '/join', {nickname:'再来入座',requireSeat:true})).json();
  assert.equal(members().find((m) => m.token === player.token).seat, 1);
});

test('邀请等待只返回公开座位变化，忽略就绪、换位置和围观，不会给等待者登记身份', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-availability-'));
  const server = await start(dir);
  const stop = new AbortController();
  t.after(async () => { stop.abort(); await server.stop(); rmSync(dir, {recursive:true, force:true}); });
  const post = async (url, data, token) => {
    const res = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json', ...(token && {Authorization:'Bearer '+token})}, body:JSON.stringify(data)});
    assert.ok(res.ok, String(res.status));
    return res.json();
  };
  const host = await post(server.origin + '/api/rooms', {nickname:'等位测试'});
  const url = server.origin + '/api/rooms/' + host.code;
  const current = await (await fetch(url)).json();
  assert.deepEqual(Object.keys(current).sort(), ['availability','code','difficulty','entryGeneration','entryRetry','mode','name','occupied','phase']);
  assert.equal(current.occupied, 1);
  const wait = async (previous, signal = stop.signal) => {
    const res = await fetch(url + '?waitFor=' + encodeURIComponent(previous.availability), {signal});
    assert.equal(res.status, 200);
    return res.json();
  };
  const held = wait(current);
  await post(url + '/actions', {type:'ready',value:true}, host.token);
  await post(url + '/actions', {type:'sit',seat:4}, host.token);
  await post(url + '/join', {watch:true,nickname:'真正的观众'});
  assert.deepEqual(await (await fetch(url)).json(), current);
  await post(url + '/actions', {type:'difficulty',difficulty:'devil'}, host.token);
  const changed = await held;
  assert.equal(changed.difficulty, 'devil');
  assert.notEqual(changed.availability, current.availability);
  assert.deepEqual(await wait(current), changed);
  const canceled = new AbortController();
  const dropped = wait(changed, canceled.signal);
  canceled.abort();
  await assert.rejects(dropped, {name:'AbortError'});
  const next = wait(changed);
  await post(url + '/join', {nickname:'真正的玩家',requireSeat:true});
  assert.equal((await next).occupied, 2);
  assert.equal(JSON.parse(readFileSync(join(dir, host.code + '.json'))).members.length, 3);
});

test('移出成员会关闭他的事件流，作废旧凭据和入房申请，原邀请仍可加入', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-kick-'));
  let server = await start(dir);
  const streams = new AbortController();
  t.after(async () => { streams.abort(); await server.stop(); rmSync(dir, {recursive:true, force:true}); });

  const send = (path, data, method = 'POST', token) => fetch(server.origin + path, {method,
    headers:{'Content-Type':'application/json', ...(token && {Authorization:'Bearer ' + token})},
    body:JSON.stringify(data)});
  const {code, token:host} = await (await send('/api/rooms', {nickname:'房主'})).json();
  const path = '/api/rooms/' + code;
  const entry = {nickname:'访客', requireSeat:true, attempt:newEntry(server.origin, code, {}).key};
  const {token:peer} = await (await send(path + '/join', entry, 'PUT')).json();
  const action = (token, data) => send(path + '/actions', data, 'POST', token);
  const events = (token) => fetch(server.origin + path + '/events?v=2', {
    headers:{Authorization:'Bearer ' + token}, signal:streams.signal
  });
  const state = async (token) => (await (await action(token, {type:'sync'})).json()).state;
  const sockets = await Promise.all([events(peer), events(peer)]);
  assert(sockets.every((socket) => socket.ok));
  const staff = await state(host), guest = await state(peer);
  const id = guest.self;
  const kick = {type:'kick', memberId:id};
  assert.equal(guest.kickMembers, undefined);
  assert.equal((await action(peer, {...kick, memberId:staff.self})).status, 403);
  assert.equal((await action(host, {...kick, memberId:staff.self})).status, 409);
  assert.equal((await action(host, kick)).status, 200);
  for (const socket of sockets) {
    const packets = (await socket.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(6)));
    assert.deepEqual(packets.at(-1), {type:'removed'});
    assert(!packets.at(-1).state);
  }
  assert.equal((await events(peer)).status, 401);
  assert.equal((await action(peer, {type:'sync'})).status, 401);
  assert.equal((await send(path + '/join', entry, 'PUT')).status, 410);
  assert(!(await state(host)).kickMembers.some((member) => member.id === id));
  await server.stop();
  server = await start(dir);
  assert.equal((await events(peer)).status, 401);
  assert.equal((await send(path + '/join', entry, 'PUT')).status, 410);
  const fresh = await send(path + '/join', {...entry, attempt:newEntry(server.origin, code, {}).key}, 'PUT');
  assert.equal(fresh.status, 201);
  const returned = await fresh.json();
  const current = await state(returned.token);
  assert.notEqual(current.self, id);
  assert.equal(current.members.find((member) => member.id === current.self).seat, 1);
});

test('旧房间两天后可恢复，成绩归档经重启不变，访问须有本房凭据', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-http-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const { room, member } = Room.create('0123456789', {nickname:'甲'}, () => {});
  const peer = room.add('乙', false);
  const connections = [member, peer].map((m) => room.connect(m, () => {}));
  for (const m of [member, peer]) room.command(m, {type:'ready',value:true});
  room.command(member, {type:'start'});
  const original = room.data.round;
  room.command(member, {type:'end-round',round:original.id}, original.startAt + 100);
  connections.forEach((close) => close()); clearTimeout(room.timer);
  room.data.updatedAt = Date.now()-2*86_400_000;
  writeFileSync(join(dir,'0123456789.json'),JSON.stringify(room.data));
  let server = await start(dir);
  t.after(async () => { await server.stop(); });
  const path='/api/rooms/0123456789';
  const auth={ Authorization:'Bearer '+member.token };
  const fetchPage = async () => (await fetch(server.origin+path+'/history',{headers:auth})).json();
  assert.equal((await fetch(server.origin+path+'/history')).status,401);
  const page=await fetchPage();
  assert.deepEqual(page.rounds[0].round.result, original.result);
  assert(!JSON.stringify(page).includes(member.token));
  assert.equal((await fetch(server.origin+path+'/history?before=bad',{headers:auth})).status,400);
  const rematch=await fetch(server.origin+path+'/actions',{method:'POST',headers:{...auth,'Content-Type':'application/json'},body:'{"type":"rematch"}'});
  const lobby=(await rematch.json()).state;
  assert.equal(lobby.phase,'lobby'); assert.equal(lobby.historyLast,1); assert(!JSON.stringify(lobby).includes(original.result.ranking[0].comment));
  await server.stop(); server=await start(dir);
  assert.deepEqual(await fetchPage(),page);
  assert.equal(JSON.parse(readFileSync(join(dir,'0123456789.json'))).phase,'lobby');

  const asset=await fetch(server.origin+'/long-prompts.js',{headers:{'Accept-Encoding':'gzip'}});
  const decoded=await asset.arrayBuffer();
  assert.equal(asset.headers.get('content-encoding'),'gzip');
  assert(Number(asset.headers.get('content-length')) < decoded.byteLength);
  const cached=await fetch(server.origin+'/long-prompts.js',{headers:{'If-None-Match':asset.headers.get('etag')}});
  assert.equal(cached.status,304); assert.equal((await cached.text()).length,0);
  const plain=await fetch(server.origin+'/long-prompts.js',{method:'HEAD',headers:{'Accept-Encoding':'gzip;q=0'}});
  assert.equal(plain.headers.get('content-encoding'),null);
  assert.equal(Number(plain.headers.get('content-length')),decoded.byteLength);
  const installer=await fetch(server.origin+'/textdesk.tgz',{method:'HEAD',redirect:'manual'});
  assert.equal(installer.status,302);
  assert.equal(installer.headers.get('cache-control'),'no-store');
  const info=await fetch(server.origin+'/terminal-info');
  assert.equal(info.status,200);
  assert.equal(installer.headers.get('location'),(await info.json()).archive);
});

test('离线包逐项校验公开资源，单练和战绩走本地页面，房间数据始终向服务请求', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'textdesk-offline-'));
  const server = await start(dir);
  t.after(async () => { await server.stop(); rmSync(dir, {recursive:true, force:true}); });
  const worker = await fetch(server.origin + '/offline-worker.js');
  assert.match(worker.headers.get('content-type'), /javascript/);
  assert.equal(worker.headers.get('cache-control'), 'no-cache');
  const events = {}, stored = new Map();
  const names = new Set(['textdesk-practice-previous', 'another-app']);
  let claimed = false, failDownload = true;
  const cache = {
    async addAll(requests) {
      if (failDownload) throw Error('download interrupted');
      await Promise.all(requests.map(async (request) => {
        assert.equal(request.credentials, 'omit');
        assert.match(request.integrity, /^sha256-/);
        const response = await fetch(request);
        assert.equal(response.status, 200);
        stored.set(request.url, await response.text());
      }));
    },
    match(key) { return stored.get(key.href); }
  };
  runInNewContext(await worker.text(), { URL, Request,
    self:{ location:{origin:server.origin}, addEventListener:(key, fn) => { events[key] = fn; }, clients:{claim:() => { claimed = true; }} },
    caches:{ has:async (name) => names.has(name), open:async (name) => { names.add(name); return cache; },
      keys:async () => [...names], delete:async (name) => names.delete(name) }
  });
  const lifecycle = (name) => new Promise((resolve) => events[name]({ waitUntil:resolve }));
  await assert.rejects(lifecycle('install'), /interrupted/);
  assert.deepEqual([...names], ['textdesk-practice-previous', 'another-app']);
  failDownload = false;
  await lifecycle('install');
  await lifecycle('activate');
  assert.equal(claimed, true);
  assert(!names.has('textdesk-practice-previous') && names.has('another-app'));
  function read(path, {method = 'GET', mode, headers} = {}) {
    let response;
    events.fetch({ request:{url:server.origin + path, method, mode, headers:new Headers(headers)}, respondWith:(value) => { response = value; } });
    return response;
  }
  for (const path of ['/', '/practice?difficulty=hard', '/history?record=a', '/r/0123456789']) {
    assert.match(await read(path, {mode:'navigate'}), /id="night-game"/);
  }
  for (const path of ['/app.js', '/practice.js', '/composer.js', '/input-words.js', '/long-prompts.js']) {
    assert.equal(await read(path), stored.get(server.origin + path));
    assert(stored.has(server.origin + path));
  }
  for (const path of ['/api/rooms/0123456789/events', '/api/device/pull', '/health', '/textdesk.tgz']) {
    assert.equal(read(path), undefined);
    assert(!stored.has(server.origin + path));
  }
  assert.equal(read('/app.js', {method:'POST'}), undefined);
  assert.equal(read('/app.js', {headers:{Authorization:'Bearer test'}}), undefined);
});

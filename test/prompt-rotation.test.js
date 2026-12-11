import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {restoreRotation} from '../prompt-rotation.js';

function directory(t) {
  const root = mkdtempSync(join(tmpdir(),'textdesk-prompt-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  return root;
}

test('房间整体回退、部分恢复、出现新房与旧索引同时存在时，按实际房间选最近轮换', (t) => {
  const root = directory(t);
  const first = join(root,'0000000001.json'), second = join(root,'0000000002.json');
  const data = (sequence, id) => JSON.stringify({promptRotation:{sequence,race:[id]}});
  writeFileSync(first,data(3,'m01')); writeFileSync(second,data(4,'m02'));
  assert.deepEqual(restoreRotation(root),{sequence:4,race:['m02']});
  assert.equal(restoreRotation(root).sequence,4);
  const when = statSync(first).mtime;
  writeFileSync(first+'.restore',data(7,'m07')); utimesSync(first+'.restore',when,when); renameSync(first+'.restore',first);
  assert.deepEqual(restoreRotation(root),{sequence:7,race:['m07']});
  writeFileSync(first,data(1,'m00'));
  assert.deepEqual(restoreRotation(root),{sequence:4,race:['m02']});
  unlinkSync(second);
  assert.equal(restoreRotation(root).sequence,1);
  writeFileSync(join(root,'0000000003.json'),data(9,'m09'));
  assert.equal(restoreRotation(root).sequence,9);
  const index = join(root,'.prompt-rotation-v1.index');
  const damaged = readFileSync(index,'utf8').replace('"sequence":9','"sequence":0');
  writeFileSync(index,damaged);
  assert.deepEqual(restoreRotation(root),{sequence:9,race:['m09']});
  assert.notEqual(readFileSync(index,'utf8'),damaged);
});

test('旧版轮换时间和顺序保留，损坏房间被修好后重新参加选题', (t) => {
  const root = directory(t);
  const old = (id,updatedAt,used) => writeFileSync(join(root,id+'.json'),JSON.stringify({updatedAt,used}));
  old('0000000001',20,['m2','w2-2']); old('0000000002',10,['w4-1','m1']); old('0000000003',30,[]);
  const path = join(root,'0000000004.json');
  writeFileSync(path,'{broken');
  const expected = {sequence:0,race:['m1','m2'],relay:['w4-1','w2-2']};
  assert.deepEqual(restoreRotation(root),expected);
  assert.deepEqual(restoreRotation(root),expected);
  old('0000000004',25,['m3']);
  assert.deepEqual(restoreRotation(root).race,['m1','m2','m3']);
});

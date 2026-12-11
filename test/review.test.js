import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../room.js';
import { Practice } from '../public/practice.js';
import { makeBackup, mistakeBookPage, parseBackup, personalRecord, performanceSummary, validDraft } from '../public/history.js';
import { invitePath, inviteTarget } from '../public/invite.js';
import { isReviewChar, mistakeLabel, reviewAfter, reviewNextLabel, reviewPlan, reviewQueue, reviewSet, reviewStatus } from '../public/review.js';
import { chars } from '../public/rules.js';

function edit(p, text, now) {
  p.submit([{ base:p.record.position, text, edit:p.record.edit + 1 }], now);
}
test('判字保存错位的目标字和原句，兼容可略标点、连续重错、代理对与断点续练', () => {
  let draft;
  const p=new Practice({saveDraft:(d)=>{draft=structuredClone(d);}});
  p.start('hard'); p.prompt={id:'fixture',title:'行程',text:'行程，𠮷日启程。'};
  edit(p,'行程错',10);
  edit(p,'另一个候选',11);
  const resumed=new Practice(); assert(resumed.resume(draft));
  edit(resumed,'𠮷日启程',15);
  const row=personalRecord(resumed.snapshot());
  assert.deepEqual(row.mistakes,[{char:'𠮷',count:2,phrase:'𠮷日启程'}]);
  assert(!makeBackup([row]).includes('候选'));
  assert.equal(row.errors,2);
  assert.deepEqual(parseBackup(makeBackup([row])),[row]);
});

test('复练不消耗题池，不混入单练最佳；打对的目标出队，重错或提前结束的仍在', () => {
  let draws=0;
  const p=new Practice({save:()=>draws++});
  p.start('easy'); p.prompt={id:'fixture',title:'天气',text:'天气晴好。'};
  edit(p,'错',100); edit(p,'天错',101); edit(p,'气晴好',102);
  const source=personalRecord(p.snapshot()), plan=reviewPlan(reviewQueue([source]));
  assert.equal(plan.prompt.text,'天气晴好。');
  p.start(plan.difficulty,plan.prompt);edit(p,'天错',110);edit(p,'气晴好',112);
  const drill=personalRecord(p.snapshot());
  assert.equal(draws,1); assert.equal(drill.mode,'review'); assert.equal(performanceSummary([source,drill],'solo','easy').total,1);
  assert.deepEqual(reviewQueue([drill,source]).map((e)=>[e.char,e.count]),[['气',2]]);
  const next=reviewPlan(reviewQueue([source,drill]));
  p.start('easy',next.prompt);edit(p,'天',120);p.finish(130);
  const short=personalRecord(p.snapshot());
  assert.equal(reviewQueue([source,drill,short])[0].count,2);
  p.start('easy',next.prompt);edit(p,next.prompt.text,140);
  const clean=personalRecord(p.snapshot());
  assert.deepEqual(reviewQueue([clean,drill,short,source]),[]);
  assert.equal(draws,1);
  assert.deepEqual(parseBackup(makeBackup([source,drill,short,clean])).length,4);
  const legacy={...source};delete legacy.mistakes;
  assert.equal(JSON.parse(makeBackup([legacy])).version,1);
  assert.deepEqual(reviewQueue([legacy]),[]);
});

function eightMisses() {
  const p = new Practice();
  p.start('hard', {id:'eight', title:'八字原局', text:'风晴云淡，山高水长。'});
  let time = 10;
  for (const char of '风晴云淡山高水长') {
    edit(p, '错', time++);
    edit(p, char, time++);
  }
  return personalRecord(p.snapshot());
}

test('原局八个错字分两组，跨端导入、续打和重看原局都保留已练进度及原句', () => {
  const source = eightMisses();
  assert.equal(source.mistakes.length, 8);
  const initial = reviewSet([source], 'easy', source.id);
  assert.equal(reviewNextLabel(initial), '复练本局错字');
  const first = reviewPlan(initial.pending, source.id);
  const p = new Practice();
  p.start(first.difficulty, first.prompt);
  edit(p, first.prompt.text, 100);
  const done = personalRecord(p.snapshot());
  const legacy = {...done};
  delete legacy.reviewSource;
  for (const drill of [done, legacy]) {
    const imported = parseBackup(makeBackup([drill, source]));
    const left = reviewAfter(imported, source);
    assert.equal(reviewNextLabel(left), '继续原局复练 · 剩余 2 字');
    assert.deepEqual(left.pending, initial.original.filter((m) => !first.prompt.reviewChars.includes(m.char)));
    const next = reviewPlan(left.pending, source.id);
    assert.equal(next.difficulty, 'hard');
    assert.equal(next.prompt.text, [...new Set(left.pending.map((m) => m.phrase))].join('，') + '。');
    p.start(next.difficulty, next.prompt);
    edit(p, next.prompt.text[0], 200);
    const draft = p.draftAt(201), second = new Practice();
    assert(second.resume(draft));
    assert(!validDraft({...draft, prompt:{...draft.prompt, reviewSource:draft.id}}));
    assert(!validDraft({...draft, prompt:{...draft.prompt, reviewSource:'https://invalid.test'}}));
    assert(!validDraft({...draft, prompt:{...draft.prompt, reviewChars:undefined}}));
    edit(second, next.prompt.text.slice(1), 202);
    const final = personalRecord(second.snapshot());
    assert.equal(final.reviewSource, source.id);
    const restored = new Practice();
    assert(restored.restore(second.snapshot()));
    assert.deepEqual(personalRecord(restored.snapshot()), final);
    assert.deepEqual(parseBackup(makeBackup([final])), [final]);
    assert.throws(() => makeBackup([{...source, reviewSource:final.id}]), /原局/);
    assert.throws(() => makeBackup([{...final, reviewSource:final.id}]), /原局/);
    assert.throws(() => makeBackup([{...final, reviewSource:'../other'}]), /原局/);
    assert.equal(reviewStatus(reviewAfter(imported, final)), '原局已练清 8 / 8 个错字');
    assert.deepEqual(reviewQueue([...imported,final]), []);
    assert.equal(reviewStatus(reviewAfter([final], final)), '此设备还没有原局战绩');
  }
});

test('只按同档已完成复练的目标消项，重错字让位给未练字，原局仍保留已掌握证明', () => {
  const source = eightMisses();
  const initial = reviewSet([source], null, source.id), chars = initial.pending.map((m) => m.char);
  const make = (id, targets, overrides = {}) => ({...source, id, mode:'review', endedAt:source.endedAt + 1,
    errors:0, mistakes:[], reviewChars:targets, ...overrides});
  const partial = make('partial', [chars[7]], {status:'stopped'});
  const otherLevel = make('other-level', [chars[7]], {difficulty:'devil'});
  const old = make('earlier', [chars[7]], {endedAt:source.endedAt - 1});
  const matching = make('linked', chars.slice(0, 6), {reviewSource:source.id, endedAt:source.endedAt - 5,
    errors:1, mistakes:[initial.original[0]]});
  const records = [source, partial, otherLevel, old, matching];
  assert.deepEqual(reviewSet(records, null, source.id).pending.map((m) => m.char), [chars[6], chars[7], chars[0]]);
  assert.deepEqual(new Set(reviewQueue(records, 'hard').map((m) => m.char)), new Set([chars[0], chars[6], chars[7]]));
  const fresh = {...source, id:'later', endedAt:source.endedAt + 5, mistakes:[initial.original[1]], errors:1};
  assert(!reviewAfter([...records,fresh], source).pending.some((m) => m.char === chars[1]));
  assert(reviewQueue([...records,fresh], 'hard').some((m) => m.char === chars[1]));
  assert.equal(reviewStatus(reviewAfter([{...source, mistakes:undefined}], {...source, mistakes:undefined})), '这局只保存了差错次数');
});

test('全部难度保留其他档的待练项目，按字或原句搜索，跨页可单练指定原句', () => {
  const hard = eightMisses();
  const easy = {...hard, id:'easy-eight', difficulty:'easy', endedAt:hard.endedAt + 1};
  const last = {...hard, id:'clean-devil', difficulty:'devil', endedAt:hard.endedAt + 10, mistakes:[], errors:0};
  const records = [last,easy,hard];
  const queue = reviewQueue(records);
  const all = mistakeBookPage(queue);
  assert.deepEqual(all.counts, {easy:8,hard:8});
  assert.equal(all.found, 16);
  const second = mistakeBookPage(queue, {page:2});
  assert.equal(second.rows.length, 6);
  const word = second.rows[0];
  const result = mistakeBookPage(queue, {query:word.char});
  assert.deepEqual(result.rows.slice(0, 2).map((r) => r.char), [word.char,word.char]);
  assert(result.rows.slice(2).every((r) => r.phrase.includes(word.char)));
  assert.equal(mistakeBookPage(queue, {query:'不存在'}).found, 0);
  assert.equal(mistakeBookPage(queue, {difficulty:'devil'}).found, 0);
  const level = mistakeBookPage(queue, {difficulty:word.difficulty, query:word.phrase});
  assert(level.rows.some((r) => r.char === word.char));
  assert(level.rows.every((r) => r.difficulty === word.difficulty && r.phrase === word.phrase));
  const plan = reviewPlan(level.available, null, word.char);
  assert.deepEqual(plan.prompt.reviewChars, [word.char]);
  assert.equal(plan.prompt.text, word.phrase + '。');
  const p = new Practice();
  p.start(plan.difficulty, plan.prompt); edit(p, plan.prompt.text, 300);
  const after = reviewQueue([...records,personalRecord(p.snapshot())]);
  assert.equal(after.length, 15);
  assert(!after.some((r) => r.char === word.char && r.difficulty === word.difficulty));
  assert(after.some((r) => r.char === word.char));
  assert.equal(reviewPlan(after, null, '𠮷'), null);
  for (const char of ['𠮷','Ａ','8']) assert(isReviewChar(char));
  for (const char of ['', '两个', '。', '../']) assert(!isReviewChar(char));
});

test('并行与接力都记录自己的错字，重复提交、非法批次、其他成员的实时消息不产生或泄露记录', (t) => {
  for (const mode of ['race','relay']) {
    const {room,member:a}=Room.create('1234567890',{mode,nickname:'甲'},()=>{});
    const b=room.add('乙',false);
    const after=[]; const closeA=room.connect(a,()=>{}), closeB=room.connect(b,(e)=>after.push(e));
    t.after(()=>{closeA();closeB();clearTimeout(room.timer);});
    for(const m of [a,b]) room.command(m,{type:'ready',value:true});
    room.command(a,{type:'start'});
    const round=room.data.round, now=round.startAt+20;
    const input=mode==='race'?round.prompt.text:round.prompt.lines[0];
    const cmd={type:'edit-batch',retry:true,round:round.id,turn:mode==='relay'?0:null,edits:[{edit:1,base:0,text:'龖'}]};
    assert.throws(()=>room.command(a,{...cmd,edits:[...cmd.edits,{edit:2,base:88,text:'不'}]},now));
    room.command(a,cmd,now);room.command(a,cmd,now);
    assert(!JSON.stringify(after).includes('"mistakes"'));
    room.command(a,{type:'end-round',round:round.id},now+10);
    const own=personalRecord(room.snapshot(a)), peer=room.snapshot(b);
    assert.equal(own.errors,1);assert.equal(own.mistakes[0].char,chars(input)[0]);
    assert(!JSON.stringify(peer).includes('"mistakes"'));
    assert.equal(mistakeLabel(own.mistakes),chars(input)[0]+' ×1');
  }
});

test('邀请框接受两端复制的命令、完整域名或 IP 地址、裸编号，并保留显式观战意图', () => {
  const local='http://127.0.0.1:3108',host='https://example.test:8443',code='1234567890';
  for(const input of [host+'/r/'+code,'textdesk join "'+host+'/r/'+code+'"',"textdesk join '"+host+'/r/'+code+"'"]){
    assert.deepEqual(inviteTarget(input,local),{origin:host,code});
  }
  const watch=inviteTarget('textdesk join --watch http://192.168.2.20:3200/r/'+code,local);
  assert.deepEqual(watch,{origin:'http://192.168.2.20:3200',code,watch:true});assert.equal(invitePath(watch),'/r/'+code+'?watch=1');
  assert.deepEqual(inviteTarget(code,local),{origin:local,code});
  assert.deepEqual(inviteTarget('/r/'+code,local),{origin:local,code});
  for(const bad of ['https://u:p@example.test/r/'+code,'textdesk join "'+host+'/r/'+code+'" && echo anything','ftp://host/r/'+code])
    assert.throws(()=>inviteTarget(bad,local));
});

import { reviewAfter, reviewNextLabel, reviewQueue, reviewStatus } from './review.js';
import { awardName, dateLabel, difficultyFilters, groupPath, historyModes, historyPage, historyPageSize, historyResults, importSummary, makeBackup, mistakeBookPage, modeFilters, readBackup, rateLabel, receiptId, receiptPath, recordDetail, relayRankNote, resultLabel, resultMemberLabel, runPath, trendLines, turnLabel } from './history.js';
import { chars, playerTiming } from './rules.js';
import { difficultyNames, difficultyOf, modeNames, secondsLabel } from './session-labels.js';
import { deviceStore, drafts, journal, recoverHistory, watchDrafts } from './browser-history.js';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const options = (labels, selected) => Object.entries(labels).map(([key, name]) =>
  '<option value="' + key + '"' + (key === selected ? ' selected' : '') + '>' + name + '</option>').join('');
const button = (key, label, disabled = false) => '<button class="btn small ghost" data-' + key + (disabled ? ' disabled' : '') + '>' + label + '</button>';

function readList() {
  const p = new URLSearchParams(location.search), mode = p.get('mode'), difficulty = p.get('difficulty');
  const n = Number(p.get('page'));
  return { mode: Object.hasOwn(modeFilters, mode) ? mode : 'all', difficulty: Object.hasOwn(difficultyFilters, difficulty) ? difficulty : 'all',
    query: (p.get('q') || '').trim().slice(0, 240), page: Number.isSafeInteger(n) && n > 0 ? n : 1, anchor: p.get('at') || '', book:p.get('book') === '1' };
}

function listPath({mode, difficulty, query, page, anchor, book}, record) {
  const p = new URLSearchParams();
  if (record) p.set('record', record);
  if (mode !== 'all') p.set('mode', mode);
  if (difficulty !== 'all') p.set('difficulty', difficulty);
  if (query) p.set('q', query);
  if (page > 1) p.set('page', page);
  if (anchor) p.set('at', anchor);
  if (book) p.set('book', '1');
  return '/history' + (p.size ? '?' + p : '');
}

export function reviewPath(difficulty, source, {again, char} = {}) {
  const query = new URLSearchParams({review:'1', difficulty});
  if (source) query.set('from', source);
  if (again) query.set('again', '1');
  if (char !== undefined) query.set('char', char);
  return '/practice?' + query;
}

export async function readReviewRows(source, signal, refresh = false) {
  await recoverHistory();
  let rows = await journal.list();
  const missing = source && !rows.some((r) => r.id === source);
  if ((refresh || missing) && deviceStore.getItem('textdesk:device-link') && navigator.onLine && !signal.aborted) {
    const {synchronize} = await import('./browser-sync.js');
    try { await synchronize(); }
    catch (error) { if (missing) throw error; }
    rows = await journal.list();
  }
  return rows;
}

export function showReviewActions(target, row, signal) {
  if (!target || target.dataset.record === row.id) return;
  target.dataset.record = row.id;
  const drill = row.mode === 'review';
  const source = drill ? row.reviewSource : row.id;
  let lastMarkup, reads = 0;
  async function update() {
    if (!target.isConnected) { window.removeEventListener('textdesk-history-changed', update); return; }
    const read = ++reads;
    let html;
    try {
      const rows = await readReviewRows(drill ? source : null, signal);
      const set = reviewAfter(rows, row);
      const links = [];
      const add = (href, label) => links.push('<a class="btn small ghost" href="' + escape(href) + '">' + escape(label) + '</a>');
      if (set.pending.length) add(reviewPath(row.difficulty, source), reviewNextLabel(set));
      else if (set.original?.length) add(reviewPath(row.difficulty, source, {again:true}), '重练一组原句');
      if (drill && row.mistakes?.length) add(reviewPath(row.difficulty, row.id), '复练本轮错字');
      if (drill && source) add(receiptPath(source), '回看原局战绩');
      if (drill && !source) add('/history?book=1&difficulty=' + row.difficulty, '回错字本挑字');
      html = '<p>' + escape(reviewStatus(set)) + '</p>' + (links.length ? '<div class="button-row">' + links.join(' ') + '</div>' : '');
    } catch {
      html = '<p>暂时无法读取复练进度。</p><a class="btn small ghost" href="' + escape(reviewPath(row.difficulty, source)) + '">重新读取错字本</a>';
    }
    if (read === reads && !signal.aborted && target.isConnected && lastMarkup !== html) {
      target.innerHTML = html;
      lastMarkup = html;
    }
  }
  window.addEventListener('textdesk-history-changed', update, {signal});
  return update();
}

export async function showReceipt(root, value, signal, saved) {
  const id = receiptId(value);
  const back = '<a class="btn small ghost" href="' + escape(listPath(readList())) + '" data-history>返回战绩列表</a>';
  root.innerHTML = '<div class="screen-width room-shell history-page"><section class="surface history-panel" role="status">正在查找这局战绩…</section></div>';
  const panel = root.querySelector('.history-panel');
  let row = saved, detail = '';
  try {
    if (!row && id) {
      await recoverHistory();
      [row] = await journal.rows([id]);
      if (!row && deviceStore.getItem('textdesk:device-link') && !signal.aborted) {
        const {synchronize} = await import('./browser-sync.js');
        await synchronize();
        [row] = await journal.rows([id]);
      }
    }
  } catch (error) { detail = error.message; }
  if (signal.aborted) return;
  panel.removeAttribute('role');
  if (!row) {
    panel.innerHTML = '<h1>未找到这局战绩</h1><p>' + escape(detail || '请确认打开了当时的服务地址。也可以关联原设备，或从旧备份导入战绩。') +
      '</p><div class="button-row">' + back + '<button type="button" class="btn small ghost" data-retry-practice>重新查找</button><a class="btn small ghost" href="/practice" data-practice>新开单练</a></div>';
    return;
  }
  panel.innerHTML = '<div class="room-head"><h1>' + escape(row.title) + '</h1>' + back + '</div>' + receiptBody(row);
  if (row.mode === 'relay' && row.status !== 'completed' && !row.relayPartial) {
    const refreshTime = async () => {
      const [updated] = await journal.rows([row.id]);
      if (signal.aborted || !updated?.relayPartial) return;
      window.removeEventListener('textdesk-history-changed',update);
      panel.querySelector('[data-receipt-lines]').innerHTML = receiptLines(recordDetail(updated).slice(2));
    };
    const update = () => refreshTime().catch(() => {});
    window.addEventListener('textdesk-history-changed',update,{signal});
    update();
  }
  await showReviewActions(panel.querySelector('[data-review-actions]'), row, signal);
}

const receiptLines = (lines) => lines.map((line) => '<p>' + escape(line) + '</p>').join('');

function receiptBody(row) {
  const [when, , ...lines] = recordDetail(row);
  return '<p>' + escape(when) +
    (row.room ? ' · ' + escape(row.room) : '') + '</p><div data-receipt-lines>' + receiptLines(lines) + '</div>' +
    '<div class="button-row"><a class="btn small ghost" data-history href="' + escape(groupPath(row)) + '">查看本档表现</a>' +
    '<button class="btn small ghost" data-copy-receipt="' + escape(row.id) + '">复制本局链接</button></div>' +
    (row.mode === 'review' || row.errors ? '<div data-review-actions></div>' : '');
}

export function showRoomReceipt(dialogBody, row, signal) {
  dialogBody('我的本局战绩', '<div id="room-receipt"><h3>' + escape(row.title) + '</h3>' + receiptBody(row) + '</div>');
  return showReviewActions(document.querySelector('#room-receipt [data-review-actions]'), row, signal);
}

function mistakeBook() {
  const section = document.createElement('section');
  section.className = 'review-book';
  section.innerHTML = '<h2></h2><div class="button-row" data-book-levels></div><p data-book-empty class="quiet"></p>' +
    '<details><summary>挑字练原句</summary><label>查字或原句<input class="field" type="search" maxlength="40"></label>' +
    '<p data-book-count class="quiet" role="status"></p><ul class="book-words"></ul><div class="button-row" data-book-pages></div></details>';
  const find = (selector) => section.querySelector(selector);
  const picker = find('details'), search = find('input'), words = find('ul');
  let records, level, queue = [], page = 1;
  function paintWords() {
    const result = mistakeBookPage(queue, {query:search.value, page});
    page = result.page;
    find('[data-book-count]').textContent = result.found ? '共 ' + result.found + ' 项' : '没有匹配的待练字。';
    words.innerHTML = result.rows.map((item) => '<li><div><strong>' + escape(item.char) + '</strong> <small>' +
      difficultyNames[item.difficulty] + ' · 错 ' + item.count + ' 次</small><p>' + escape(item.phrase) + '</p></div>' +
      '<a class="btn small ghost" href="' + escape(reviewPath(item.difficulty, null, {char:item.char})) + '">练「' + escape(item.char) + '」</a></li>').join('');
    find('[data-book-pages]').innerHTML = result.pages > 1 ? button('book-prev', '上一页', page === 1) +
      '<span>第 ' + page + ' / ' + result.pages + ' 页</span>' + button('book-next', '下一页', page === result.pages) : '';
  }
  search.oninput = () => { page = 1; paintWords(); };
  picker.ontoggle = () => { if (picker.open) paintWords(); };
  section.onclick = (event) => {
    const button = event.target.closest('[data-book-next],[data-book-prev]');
    if (!button) return;
    const next = button.hasAttribute('data-book-next');
    page += next ? 1 : -1;
    paintWords();
    const buttons = find('[data-book-pages]');
    (buttons.querySelector((next ? '[data-book-next]' : '[data-book-prev]') + ':not(:disabled)') ?? buttons.querySelector('button:not(:disabled)'))?.focus();
  };
  return (rows, difficulty) => {
    if (records === rows && level === difficulty) return section;
    if (level !== difficulty) { page = 1; search.value = ''; }
    records = rows;
    level = difficulty;
    queue = reviewQueue(rows, level === 'all' ? undefined : level);
    find('h2').textContent = '错字本 · ' + difficultyFilters[level];
    const {counts} = mistakeBookPage(queue);
    find('[data-book-levels]').innerHTML = Object.entries(difficultyNames).filter(([key]) => counts[key]).map(([key,name]) =>
      '<a class="btn small ghost" href="' + escape(reviewPath(key)) + '">复练' + name + ' · 待练 ' + counts[key] + ' 字</a>').join(' ');
    find('[data-book-empty]').textContent = queue.length ? '' : level === 'all' ? '目前没有待练的错字。' : '这档目前没有待练的错字。';
    find('[data-book-empty]').hidden = Boolean(queue.length);
    picker.hidden = !queue.length;
    if (picker.open) paintWords();
    return section;
  };
}

export function draftLabel(draft) {
  return draft.prompt.title + ' · ' + difficultyNames[difficultyOf(draft.difficulty)] + ' · ' +
    draft.record.position + '/' + chars(draft.prompt.text).length + ' 字符';
}

export function showDraftLinks(list, current) {
  // Keep existing links in place so typing in another tab won't move keyboard focus.
  const existing = new Map(Array.from(list.children, (item) => [item.dataset.run, item]));
  for (const draft of Array.from(current.values()).sort((a, b) => b.updatedAt - a.updatedAt)) {
    let item = existing.get(draft.id);
    if (!item) {
      item = document.createElement('li');
      item.dataset.run = draft.id;
      const link = document.createElement('a');
      link.href = runPath(difficultyOf(draft.difficulty), draft.id);
      item.append(link);
      list.append(item);
    }
    const label = draftLabel(draft);
    if (item.firstElementChild.textContent !== label) item.firstElementChild.textContent = label;
    existing.delete(draft.id);
  }
  for (const item of existing.values()) item.remove();
}

export async function showHistory(root, signal) {
  root.innerHTML = '<div class="screen-width room-shell history-page"><div class="room-head"><h1>我的战绩</h1><a class="btn small ghost" href="/" data-home>返回工作区</a></div><section class="surface history-panel"><p role="status">正在读取战绩…</p></section></div>';
  const panel = root.querySelector('.history-panel');
  const filter = readList();
  panel.innerHTML = `<form class="history-tools" role="search" aria-label="查找战绩" inert>
    <label>玩法 <select class="field" name="mode">${options(modeFilters, filter.mode)}</select></label>
    <label>难度 <select class="field" name="difficulty">${options(difficultyFilters, filter.difficulty)}</select></label>
    <div class="history-search"><label>关键词<input type="search" class="field" name="q" maxlength="240" placeholder="题目、房间名或记录编号" value="${escape(filter.query)}"></label>
    <button type="submit" class="btn small">查找</button><button type="button" class="btn small ghost" data-clear>清除</button></div>
    </form><div class="history-results"><p role="status">正在读取战绩…</p></div>`;
  const form = panel.querySelector('form'), results = panel.querySelector('.history-results');
  const search = form.elements.q;
  const book = mistakeBook();
  let rows = [], reads = 0, matches = [], page;
  const resume = document.createElement('section');
  resume.className = 'resume-list';
  resume.innerHTML = '<h2>待续的单练</h2><ul></ul>';
  const list = resume.querySelector('ul');
  let offerDrafts = false;
  watchDrafts((current) => {
    const focused = document.activeElement;
    const hadFocus = resume.contains(focused);
    offerDrafts = current.size > 0;
    resume.hidden = !offerDrafts;
    showDraftLinks(list, current);
    const backup = results.querySelector('[data-export="drafts"]');
    if (backup) backup.hidden = !offerDrafts;
    if ((hadFocus && !focused.isConnected) || (backup === focused && !offerDrafts)) {
      (list.querySelector('a') ?? search).focus({preventScroll:true});
    }
  }, signal);
  function paint(note = '') {
    const selection = historyResults(rows, filter);
    const {stats: summary, statsMode, statsDifficulty: difficulty} = selection;
    matches = selection.matches;
    page = historyPage(matches, filter.page, filter.anchor);
    filter.page = page.page;
    filter.anchor = page.start ? page.rows[0]?.id : '';
    const path = listPath(filter);
    if (location.pathname + location.search !== path) history.replaceState(history.state, '', path + location.hash);
    const expanded = new Set([...panel.querySelectorAll('details[open]')].map((item) => item.dataset.id));
    const focused = document.activeElement;
    let refocus;
    if (focused?.matches('summary, a') && focused.closest('details[data-id]')) {
      refocus = 'details[data-id="' + CSS.escape(focused.closest('details').dataset.id) + '"] ' + focused.localName;
    } else if (results.contains(focused) && focused.matches('[data-newer], [data-older]')) refocus = focused.hasAttribute('data-newer') ? '[data-newer]' : '[data-older]';
    const trend = trendLines(summary);
    const training = `
      <div data-resume-slot></div>
      <h2>本档表现 · ${historyModes[statsMode]} · ${difficultyNames[difficulty]}</h2>
      <dl class="practice-stats"><div><dt>本档记录</dt><dd>${summary.total} 局</dd></div><div><dt>完赛最佳字/分</dt><dd>${summary.best ? summary.best.value.toFixed(1) : '—'}</dd></div>
      <div><dt>近十局完赛均速</dt><dd>${summary.average === null ? '—' : summary.average.toFixed(1)}</dd></div></dl>
      <div class="history-trend">${trend.map((line) => '<p>' + escape(line) + '</p>').join('')}</div>
      <div data-book-slot></div>`;
    const records = `<section class="history-records"><h2>${filter.query ? '查找结果' : page.start ? '更早战绩' : '最近战绩'} · ${matches.length} 局</h2>
      ${page.rows.length ? page.rows.map((r) => '<details class="history-item" data-id="' + escape(r.id) + '"' + (expanded.has(r.id) ? ' open' : '') + '><summary><strong>' + escape(r.title) + '</strong><span>' + escape(resultLabel(r)) +
        ' · ' + rateLabel(r) + ' 字/分</span><small>' + dateLabel(r.endedAt) + ' · ' + historyModes[r.mode] + ' · ' + difficultyNames[r.difficulty] +
        (r.room ? ' · ' + escape(r.room) : '') + '</small></summary><div>' + recordDetail(r).map((s) => '<p>' + escape(s) + '</p>').join('') +
        '<a class="btn small ghost" data-history href="' + escape(listPath(filter, r.id)) + '">打开本局战绩</a></div></details>').join('') :
        '<p class="quiet">' + (filter.query ? '没有匹配的战绩。可以换个关键词，或选择全部玩法和难度。' : rows.length ? '这组玩法和难度还没有战绩。' : '完成单练或参加一场协作后，可以在这里回看成绩和评语。') + '</p>'}
      ${page.pages > 1 ? '<div class="button-row">' + button('newer','上一页',page.start === 0) + '<span>第 ' + page.page + ' / ' + page.pages + ' 页</span>' + button('older','下一页',page.start + historyPageSize >= matches.length) + '</div>' : ''}</section>`;
    results.innerHTML = (filter.query ? records + training : training + records) + `
      <div class="history-backup"><button class="btn small ghost" data-export ${rows.length ? '' : 'disabled'}>导出战绩</button>
      <button class="btn small ghost" data-export="drafts" ${offerDrafts ? '' : 'hidden'}>导出战绩和待续单练</button>
      <button class="btn small ghost" data-import>导入备份</button><input type="file" accept=".json,application/json" hidden>
      <span class="quiet">共 ${rows.length} 条 · 备份可在网页与终端间合并</span></div>
      <p class="history-note" role="status">${escape(note)}</p>`;
    results.querySelector('[data-resume-slot]').replaceWith(resume);
    if (resume.contains(focused)) focused.focus({preventScroll:true});
    results.querySelector('[data-book-slot]').replaceWith(book(rows, filter.difficulty));
    if (refocus) results.querySelector(refocus + ':not(:disabled)')?.focus({preventScroll:true});
    else if (focused?.closest('.review-book') && focused.isConnected) focused.focus({preventScroll:true});
  }
  async function refresh() {
    const read = ++reads;
    const next = await journal.list();
    if (signal.aborted || read !== reads) return;
    if (next.length === rows.length && next.every((row, i) => row.id === rows[i].id && row.ms === rows[i].ms && row.value === rows[i].value)) return;
    rows = next;
    paint(panel.querySelector('.history-note')?.textContent);
  }
  try {
    await recoverHistory();
    rows = await journal.list();
    if (signal.aborted) return;
    paint();
    if (filter.book) {
      const section = results.querySelector('.review-book');
      section.querySelector('details').open = true;
      section.scrollIntoView({block:'start'});
    }
  } catch { panel.textContent = '无法读取本机战绩。请检查浏览器存储是否可用，刷新后重试。'; return; }
  const update = () => refresh().catch(() => { /* A later focus or score can retry. */ });
  window.addEventListener('textdesk-history-changed', update, {signal});
  window.addEventListener('focus', update, {signal});
  document.addEventListener('visibilitychange', () => { if (!document.hidden) update(); }, {signal});
  const linked = document.createElement('details');
  linked.id = 'devices';
  linked.className = 'surface device-panel';
  panel.after(linked);
  import('./browser-sync.js').then(({ devicePanel }) => {
    if (signal.aborted) return;
    devicePanel(linked, signal, update);
    if (location.hash === '#devices') { linked.open = true; linked.scrollIntoView({block:'start'}); }
  }).catch(() => { linked.textContent = '暂时无法载入设备同步。'; });
  function applyFilters() {
    Object.assign(filter, {mode: form.elements.mode.value, difficulty: form.elements.difficulty.value, query: search.value.trim(), page: 1, anchor: ''});
    paint();
  }
  form.onsubmit = (event) => { event.preventDefault(); applyFilters(); };
  form.querySelector('[data-clear]').onclick = () => { search.value = ''; applyFilters(); search.focus(); };
  form.inert = false;
  panel.onchange = async (event) => {
    const field = event.target;
    if (field.name === 'mode' || field.name === 'difficulty') {
      applyFilters();
    } else if (field.files?.[0]) {
      try {
        const imported = readBackup(await field.files[0].text());
        await recoverHistory();
        const count = await journal.add(imported.records, true);
        const restored = [];
        for (const draft of imported.drafts) restored.push(await journal.restoreDraft(draft));
        rows = await journal.list();
        if (signal.aborted) return;
        paint(importSummary(imported.records.length, count, restored));
      } catch (error) { paint(error.message); }
    }
  };
  panel.onclick = async (event) => {
    const d = event.target.closest('button')?.dataset;
    if (!d) return;
    if ('newer' in d || 'older' in d) {
      const start = Math.max(0, page.start + ('newer' in d ? -historyPageSize : historyPageSize));
      filter.page = Math.floor(start / historyPageSize) + 1;
      filter.anchor = start ? matches[start]?.id : '';
      paint();
    }
    if ('import' in d) panel.querySelector('input[type=file]').click();
    if ('export' in d) {
      try {
        await recoverHistory();
        const records = await journal.list();
        if (signal.aborted) return;
        const pending = d.export === 'drafts' ? drafts() : [];
        const url = URL.createObjectURL(new Blob([makeBackup(records, pending)], {type:'application/json'}));
        const a = document.createElement('a');
        a.href = url;
        a.download = (pending.length ? 'textdesk-practice-' : 'textdesk-history-') + new Date().toISOString().slice(0, 10) + '.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      } catch (error) { paint(error.message); }
    }
  };
}

export function archivedDetails(item, self) {
  const { round } = item;
  return '<p>' + dateLabel(round.finishedAt) + ' · ' + modeNames[round.mode] + ' · ' + difficultyNames[round.difficulty] +
    ' · ' + secondsLabel(round.result.ms) + ' 秒</p>' +
    (round.mode === 'relay' ? '<p>' + relayRankNote + '</p>' : '') +
    round.result.ranking.map((row) => {
      const timing = playerTiming(row);
      return '<section class="past-player"><strong>' + escape(resultMemberLabel(row, round.result.ranking, self)) + ' · ' +
      (row.place ? '第 ' + row.place + ' 名' : resultLabel(row)) + '</strong><p>' +
      rateLabel(timing) + ' 字/分 · 差错 ' + row.errors + ' · 正确 ' + timing.count + '/' + row.total + ' 字 · ' +
      (timing.ms ? secondsLabel(timing.ms) + ' 秒' : '用时 —') + '</p>' +
      (row.turns ?? []).map((t) => '<p>第 ' + (t.index + 1) + ' 段 · ' + turnLabel(t) +
        ' · 正确 ' + t.count + '/' + t.total + ' 字</p>').join('') +
      '<p>' + [row.mainAward, ...round.result.awards.filter((a) => a.id === row.id)].filter(Boolean)
        .map((a) => escape(awardName(a, round.mode))).join(' · ') + '</p><p>' + escape(row.comment) + '</p></section>';
    }).join('');
}

export function showRoomHistory(dialogBody, readPage, self) {
  dialogBody('房间往期', '<div id="past-rounds" aria-live="polite"></div>');
  const panel = document.getElementById('past-rounds');
  const cursors = [null];
  async function load() {
    panel.textContent = '正在读取成绩单…';
    try {
      const page = await readPage(cursors.at(-1));
      panel.innerHTML = (page.rounds.map((item) => '<details class="history-item"><summary>第 ' + item.number + ' 局 · ' +
        escape(item.round.prompt.title) + '</summary>' + archivedDetails(item, self) + '</details>').join('') || '<p>本房间还没有已结算的局。</p>') +
        '<div class="button-row">' + (cursors.length > 1 ? button('back','上一页') : '') + (page.nextBefore ? button('next','更早的局') : '') + '</div>';
      panel.onclick = (e) => {
        const d = e.target.closest('button')?.dataset;
        if (d && 'next' in d) { cursors.push(page.nextBefore); load(); }
        if (d && 'back' in d) { cursors.pop(); load(); }
      };
    } catch (error) { panel.textContent = error.message; }
  }
  load();
}

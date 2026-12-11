import { readFileSync, writeFileSync } from 'node:fs';
import { reviewAfter, reviewNextLabel, reviewQueue, reviewStatus } from '../public/review.js';
import { dateLabel, difficultyFilters, historyModes, historyPage, historyPageSize, historyResults, importSummary, makeBackup, mistakeBookPage, modeFilters, readBackup, performanceSummary, rateLabel, recordDetail, resultLabel, trendLines } from '../public/history.js';
import { reportLines } from './screen.js';

export function transfer(journal, action, path, includeDrafts = false) {
  if (!path?.trim()) throw new Error('请输入备份文件路径。');
  if (action === 'import') {
    const {records, drafts} = readBackup(readFileSync(path, 'utf8'));
    const count = journal.add(records, true);
    return importSummary(records.length, count, drafts.map((draft) => journal.restoreDraft(draft)));
  }
  const rows = journal.list();
  const drafts = includeDrafts ? journal.drafts() : [];
  try { writeFileSync(path, makeBackup(rows, drafts), { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('此文件已存在，请使用新的备份文件名。');
    throw error;
  }
  return '已导出 ' + rows.length + ' 条战绩' + (drafts.length ? '和 ' + drafts.length + ' 局待续单练' : '') + '到 ' + path;
}

export function printHistory(rows, filter) {
  const {matches, stats, statsMode, statsDifficulty} = historyResults(rows, filter);
  const page = historyPage(matches, filter.page);
  return ['我的战绩 · ' + matches.length + ' 局 · 第 ' + page.page + ' / ' + page.pages + ' 页',
    '本档表现 · ' + historyModes[statsMode] + ' · ' + difficultyFilters[statsDifficulty], ...trendLines(stats),
    ...page.rows.map((r) => dateLabel(r.endedAt) + '  ' + r.title + (r.room ? ' · ' + r.room : '') + ' · ' + resultLabel(r) +
      ' · ' + rateLabel(r) + ' 字/分  ' + r.id),
    ...(!matches.length && filter.query ? ['没有匹配的战绩。'] : [])].join('\n');
}

export function historyMenus({ journal, liveDrafts = () => journal.drafts(), menu, field, details, tell, startReview, devices, resumeMenu, currentOverlay }) {
  let cachedRows, version;
  function records(refresh = false) {
    // Capture the generation before reading so concurrent writers invalidate the next visit.
    const stamp = journal.viewStamp();
    if (refresh || !cachedRows || stamp !== version) {
      cachedRows = journal.list();
      version = stamp;
    }
    return cachedRows;
  }
  const statsTitle = (mode, difficulty) => '本档表现 · ' + historyModes[mode] + ' · ' + difficultyFilters[difficulty];
  function showStats(mode, difficulty, stats, back) {
    return details(statsTitle(mode,difficulty), () => [
      '完赛最佳 ' + (stats.best ? stats.best.value.toFixed(1) + ' 字/分' : '—'), ...trendLines(stats),
      ...stats.recent.map((r) => r.title + ' · ' + rateLabel(r) + ' 字/分')], back);
  }
  function record(row, back, rows) {
    const lines = [...recordDetail(row), '记录编号 ' + row.id];
    let review;
    if (row.mode === 'review' || row.mistakes?.length) {
      const set = reviewAfter(rows ?? records(), row);
      lines.push(reviewStatus(set));
      if (set.pending.length || set.original?.length) review = {label:reviewNextLabel(set) || '重练一组原句',
        run:() => startReview(row.difficulty, row.mode === 'review' ? row.reviewSource : row.id, {again:!set.pending.length})};
    }
    const overlay = details(row.title, () => lines, back, review);
    if (overlay) {
      overlay.scorecard = true;
      overlay.refresh = () => {
        const updated = row.mode === 'relay' && row.status !== 'completed' && !row.relayPartial ? journal.rows([row.id])[0] : null;
        record(updated?.relayPartial ? updated : row, back);
      };
      overlay.performance = () => showStats(row.mode, row.difficulty, performanceSummary(records(),row.mode,row.difficulty), overlay.refresh);
    }
  }
  function personal(cancel, filter = {}) {
    browse(cancel, records, filter);
  }

  function book(back, difficulty = 'all', stored) {
    const read = () => reviewQueue(records(), difficulty === 'all' ? undefined : difficulty);
    let queue = stored ?? read();
    function show(query = '', number = 1) {
      const result = mistakeBookPage(queue, {query, page:number});
      const entries = Object.entries(difficultyFilters).filter(([key]) => result.counts[key]).map(([key, name]) =>
        ['复练' + name + ' · 待练 ' + result.counts[key] + ' 字', () => startReview(key)]);
      if (queue.length) entries.push([query ? '查找 · ' + query : '查字或原句', () => field('查字或原句', query, 40,
        '输入待练字或原句中的文字，清空后回车显示全部。', (q) => show(q.trim()), () => show(query, number))]);
      if (query) entries.push(['清除查找', () => show()]);
      for (const item of result.rows) entries.push(['练「' + item.char + '」 · ' + difficultyFilters[item.difficulty] + ' · 错 ' +
        item.count + ' 次 · ' + item.phrase, () => startReview(item.difficulty, null, {char:item.char})]);
      if (result.page > 1) entries.push(['上一页', () => show(query, result.page - 1)]);
      if (result.page < result.pages) entries.push(['下一页', () => show(query, result.page + 1)]);
      entries.push(['返回', back]);
      const title = '错字本 · ' + difficultyFilters[difficulty] + ' · ' + (result.found ? result.found + ' 项' : query ? '没有匹配的待练字' : '暂无待练字');
      const overlay = menu(title + (result.pages > 1 ? ' · ' + result.page + '/' + result.pages : ''), entries, back);
      if (overlay) overlay.refresh = () => { queue = read(); show(query, result.page); };
    }
    show();
  }

  function browse(cancel, list, filter, selectedId) {
    const rows = list();
    const {matches, stats, statsMode, statsDifficulty} = historyResults(rows, filter);
    const page = historyPage(matches, filter.page, filter.anchor);
    const current = {...filter, page:page.page, anchor:page.start ? page.rows[0]?.id : ''};
    const back = () => browse(cancel, list, current, selectedId);
    const change = (next) => browse(cancel, list, {...current, ...next, page:1, anchor:''});
    const title = modeFilters[current.mode ?? 'all'] + ' · ' + difficultyFilters[current.difficulty ?? 'all'] +
      ' · ' + matches.length + ' 局' + (page.pages > 1 ? ' · ' + page.page + '/' + page.pages + ' 页' : '');
    const entries = [
      [current.query ? '查找 · ' + current.query : '查找战绩', () => field('查找战绩', current.query || '', 240,
        '输入题目、房间名或记录编号。清空后回车显示全部。', (query) => change({query}), back)],
      ['选择玩法和难度', () => menu('选择玩法', Object.entries(modeFilters).map(([mode, label]) =>
        [label, () => menu('选择难度', Object.entries(difficultyFilters).map(([difficulty, name]) =>
          [name, () => change({mode, difficulty})]), back)]), back)]
    ];
    if (current.query) entries.push(['清除关键词', () => change({query:''})]);
    entries.push([statsTitle(statsMode,statsDifficulty), () => showStats(statsMode,statsDifficulty,stats,back)]);
    const unfinished = liveDrafts().length;
    if (unfinished) entries.push(['待续单练 · ' + unfinished + ' 局', () => resumeMenu(back), 'draft-list']);
    const bookLevel = current.difficulty ?? 'all';
    const queue = reviewQueue(rows, bookLevel === 'all' ? undefined : bookLevel);
    entries.push(['错字本 · ' + difficultyFilters[bookLevel] + ' · ' + queue.length + ' 项', () => book(back, bookLevel, queue)]);
    const firstRecord = entries.length;
    for (const r of page.rows) entries.push([dateLabel(r.endedAt).slice(5) + ' ' + r.title + ' · ' + resultLabel(r) + ' · ' + rateLabel(r) + ' 字/分',
      () => record(r, () => browse(cancel, list, current, r.id), list()), r.id]);
    const turn = (start) => browse(cancel, list, {...current, page: Math.floor(start / historyPageSize) + 1, anchor: start ? matches[start]?.id : ''});
    if (page.start) entries.push(['上一页', () => turn(Math.max(0, page.start - historyPageSize))]);
    if (page.start + historyPageSize < matches.length) entries.push(['更早战绩', () => turn(page.start + historyPageSize)]);
    const transfers = [['export', '导出战绩']];
    if (unfinished) transfers.push(['export', '导出战绩和待续单练', true]);
    transfers.push(['import', '导入备份']);
    for (const [action, label, includeDrafts] of transfers) {
      entries.push([label, () => field(label + ' · 文件路径', '', 2048, '输入 JSON 备份文件路径。', (path) => {
        try { const message = transfer(journal, action, path, includeDrafts); back(); tell(message); }
        catch (error) { tell(error.message); }
      }, back)]);
    }
    entries.push(['刷新战绩', () => { list(true); back(); }], ['设备同步', () => devices(back)], ['返回', cancel]);
    const overlay = menu('我的战绩 · ' + title, entries, cancel);
    if (overlay) {
      const selected = page.rows.findIndex((r) => r.id === selectedId);
      if (selected >= 0) overlay.index = firstRecord + selected;
      overlay.backLabel = '返回';
      overlay.refreshPractice = ({countChanged, scores}) => (countChanged || scores) ? browse(cancel, list, current) : null;
      overlay.refresh = () => { list(true); browse(cancel, list, current, page.rows[overlay.index - firstRecord]?.id); };
    }
    if (journal.warning) tell(journal.warning);
    return overlay;
  }

  async function past(read, cancel, self, cursors = [null]) {
    const loading = menu('正在读取房间往期…', [['返回', cancel]], cancel);
    loading.scorecard = true;
    let page;
    try { page = await read(cursors.at(-1)); }
    catch (error) {
      if (currentOverlay() === loading) { cancel(); tell(error.message); }
      return;
    }
    if (currentOverlay() !== loading) return;
    const back = () => past(read, cancel, self, cursors);
    const entries = page.rounds.map((item) => ['第 ' + item.number + ' 局 · ' + item.round.prompt.title, () => {
      const overlay = details(item.round.prompt.title, (width) =>
        [dateLabel(item.round.finishedAt), ...reportLines({...item, self}, width)], back);
      overlay.scorecard = true;
    }]);
    if (cursors.length > 1) entries.push(['上一页', () => past(read, cancel, self, cursors.slice(0, -1))]);
    if (page.nextBefore) entries.push(['更早的局', () => past(read, cancel, self, [...cursors, page.nextBefore])]);
    entries.push(['返回', cancel]);
    menu('房间往期' + (page.rounds.length ? '' : ' · 暂无已结算的局'), entries, cancel).scorecard = true;
  }
  return { personal, past, record, records, book };
}

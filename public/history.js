import { checkedMistakes, mistakeLabel, validTargets } from './review.js';
import { chars, correctCount, playerTiming, speed } from './rules.js';
import { difficultyNames, difficultyOf, modeNames, readingSources, recordLabels, secondsLabel } from './session-labels.js';

export const historyModes = { solo: '单人练习', ...modeNames, review: '错字复练' };
export const modeFilters = { all: '全部玩法', ...historyModes };
export const difficultyFilters = { all: '全部难度', ...difficultyNames };
export const historyPageSize = 10;
export const resultStates = { completed: '已完成', timeout: '超时', skipped: '有跳过段落', stopped: '提前结束', removed: '已移出' };
export const resultLabel = (row) => row.waitingTurn ? '未轮到下一棒' : resultStates[row.status] ?? '未完成';
export function turnLabel(turn) {
  if (turn.status === 'unfinished' && turn.ms === null) return '未轮到';
  return {done:'已完成', skipped:'已跳过', unfinished:'未完成'}[turn.status] ?? '未完成';
}
const safeId = /^[a-zA-Z0-9_-]{1,180}$/;
export const receiptPath = (id) => '/history?record=' + encodeURIComponent(id);
export const groupPath = ({mode, difficulty}) => '/history?' + new URLSearchParams({mode, difficulty});
export function runPath(level, id, review = false, source) {
  const query = new URLSearchParams();
  if (level !== 'easy') query.set('difficulty', level);
  if (id) query.set('run', id);
  if (review) query.set('review', '1');
  if (review && source) query.set('from', source);
  return '/practice' + (query.size ? '?' + query : '');
}

export function receiptId(value) {
  if (typeof value !== 'string') return null;
  if (safeId.test(value)) return value;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const id = /^\/history\/?$/.test(url.pathname) ? url.searchParams.get('record') :
      /^\/practice\/?$/.test(url.pathname) ? url.searchParams.get('run') : null;
    return id && safeId.test(id) ? id : null;
  } catch { return null; }
}
const safeText = (value, max) => typeof value === 'string' && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
export const dateLabel = (time) => dateFormat.format(time);
export const rateLabel = (row) => row.ms > 0 ? row.value.toFixed(1) : '—';

export const relayRankNote = '完赛按本人两棒合计的正确字速排名，每棒从接棒时计时。';

export function resultMemberLabel(entry, ranking, self) {
  const member = entry.id && ranking.find((row) => row.id === entry.id);
  if (!member) return entry.name;
  let label = member.name;
  if (ranking.some((row) => row.id !== member.id && row.name === member.name)) {
    label += Number.isInteger(member.seat) && member.seat >= 0 ? ' · ' + (member.seat + 1) + ' 号位' :
      ' · 成员 ' + (ranking.indexOf(member) + 1);
  }
  return member.id === self ? label + '（你）' : label;
}

const nonnegative = (n) => Number.isSafeInteger(n) && n >= 0;
const validReviewSource = (value) => typeof value === 'string' && safeId.test(value);
export function validDraft(draft) {
  if (draft?.prompt?.reviewChars !== undefined && !validTargets(draft.prompt.reviewChars)) return false;
  if (draft?.prompt?.reviewSource !== undefined && (!draft.prompt.reviewChars || !validReviewSource(draft.prompt.reviewSource) || draft.prompt.reviewSource === draft.id)) return false;
  try { checkedMistakes(draft?.record?.mistakes, draft?.record?.errors); } catch { return false; }
  return typeof draft?.id === 'string' && /^solo-[a-f0-9]{32}$/.test(draft.id) &&
    typeof draft.prompt?.text === 'string' && typeof draft.prompt.title === 'string' &&
    nonnegative(draft.record?.position) && draft.record.position < chars(draft.prompt.text).length &&
    nonnegative(draft.record.edit) && nonnegative(draft.record.errors) && nonnegative(draft.elapsedMs) &&
    nonnegative(draft.number) && nonnegative(draft.revision) && nonnegative(draft.updatedAt);
}

export const awardName = (award, mode) => award?.label ?? (mode === 'relay' && award?.kind === 'lightning' ? '录入速率最高' : recordLabels[award?.kind]);

// Early releases kept the original prompt and per-turn counts, but omitted the target totals.
export function compatibleResult(round) {
  const result = round.result;
  if (!result.ranking?.some((row) => row.total == null)) return result;
  const ranking = result.ranking.map((row) => {
    if (row.total != null) return row;
    if (round.mode === 'race') return { ...row, total: correctCount(round.prompt.text) };
    const turns = row.turns.map((turn) => ({ ...turn, total: correctCount(round.prompt.lines[turn.index]) }));
    return { ...row, turns, total: turns.reduce((n, t) => n + t.total, 0), progress: turns.reduce((n, t) => n + t.count, 0) };
  });
  return { ...result, ranking };
}

export function personalRecord(state, self = state.self) {
  const round = state.round;
  if (!round?.result) return null;
  const solo = Boolean(state.practice);
  const row = solo ? round.result : compatibleResult(round).ranking.find((entry) => entry.id === self);
  if (!row) return null;
  const endedAt = round.finishedAt ?? (round.startAt != null ? round.startAt + row.ms : state.serverNow);
  const legacy = solo && /^practice-\d+$/.test(round.id);
  const id = solo ? (legacy ? 'solo-old-' + endedAt + '-' + round.prompt.id : round.id) : 'room-' + round.id + '-' + self;
  const awards = [row.mainAward, ...(round.result.awards ?? []).filter((award) => award.id === self)]
    .map((award) => awardName(award, round.mode)).filter(Boolean);
  const partial = row.turns?.filter((turn) => turn.status !== 'done' && turn.ms > 0);
  const partialTime = partial?.length ? playerTiming({turns:partial}) : null;
  return { id, endedAt, mode: solo ? (round.prompt.reviewChars ? 'review' : 'solo') : round.mode, difficulty: difficultyOf(round.difficulty ?? state.difficulty),
    title: round.prompt.title, room: solo ? '' : state.name, status: row.full ? 'completed' : row.status ?? (round.finishReason === 'timeout' ? 'timeout' : 'stopped'),
    ...playerTiming(row), total: row.total, errors: row.errors,
    ...(partialTime && {relayPartial:{ms:partialTime.ms, count:partialTime.count}}),
    place: row.place ?? null, awards, comment: row.comment ?? '', ...(row.waitingTurn && {waitingTurn:true}), ...(row.mistakes?.length && { mistakes: row.mistakes }),
    ...(solo && round.prompt.reviewChars && { reviewChars: round.prompt.reviewChars }),
    ...(solo && round.prompt.reviewChars && validReviewSource(round.prompt.reviewSource) && {reviewSource:round.prompt.reviewSource}) };
}

export function validateEntry(row) {
  if (!row || typeof row.id !== 'string' || !safeId.test(row.id) || !integer(row.endedAt) || row.endedAt > 8.64e15 ||
      !Object.hasOwn(historyModes, row.mode) || !Object.hasOwn(difficultyNames, row.difficulty) ||
      !Object.hasOwn(resultStates, row.status) || !safeText(row.title, 240) || !safeText(row.room, 128) ||
      !safeText(row.comment, 512) || ![row.count, row.total, row.ms, row.errors].every(integer) ||
      row.count > row.total || !Number.isFinite(row.value) || row.value < 0 ||
      !(row.place === null || Number.isInteger(row.place) && row.place >= 1 && row.place <= 8) ||
      !Array.isArray(row.awards) || row.awards.length > 16 || !row.awards.every((award) => safeText(award, 100))) {
    throw new Error('备份中的战绩格式有误。');
  }
  const mistakes = checkedMistakes(row.mistakes, row.errors);
  const part = row.relayPartial;
  if (part !== undefined && !(row.mode === 'relay' && row.status !== 'completed' &&
      integer(part?.count) && part.count <= row.count && integer(part.ms) && part.ms > 0 && part.ms <= row.ms &&
      row.value === speed(row.count,row.ms))) throw new Error('接棒分段计时格式有误。');
  if (row.mode === 'review' ? !validTargets(row.reviewChars) : row.reviewChars !== undefined) throw new Error('复练目标格式有误。');
  if (row.reviewSource !== undefined && (row.mode !== 'review' || !validReviewSource(row.reviewSource) || row.reviewSource === row.id)) {
    throw new Error('复练的原局编号有误。');
  }
  const { id, endedAt, mode, difficulty, title, room, status, count, total, ms, errors, value, place, awards, comment } = row;
  return { id, endedAt, mode, difficulty, title, room, status, count, total, ms, errors, value, place, awards, comment,
    ...(part && {relayPartial:{ms:part.ms, count:part.count}}),
    ...(row.waitingTurn === true && mode === 'relay' && ['timeout','stopped'].includes(status) && {waitingTurn:true}),
    ...(mistakes?.length && { mistakes }), ...(row.reviewChars && { reviewChars: [...row.reviewChars] }),
    ...(row.reviewSource && {reviewSource:row.reviewSource}) };
}

// The original relay summary counted time and speed from completed legs only.
// Match that calculation before supplementing a receipt with its recorded partial legs.
export function recoverRelayTime(previous, candidate) {
  const part = candidate.relayPartial;
  if (!part || previous.relayPartial || !['id','mode','difficulty','endedAt','status','count','total','errors']
    .every((key) => previous[key] === candidate[key])) return null;
  const completedMs = candidate.ms - part.ms;
  const legacy = previous.ms === completedMs && previous.value === speed(candidate.count - part.count, completedMs);
  if (!legacy && !(previous.ms === candidate.ms && previous.value === candidate.value)) return null;
  return {...previous, ms:candidate.ms, value:candidate.value, relayPartial:part};
}

export async function recoverPastPage(page, self, store, warn) {
  const timed = page.rounds.map((item) => personalRecord(item,self)).filter((r) => r?.relayPartial);
  if (timed.length) {
    try { await store.add(timed); } catch (error) { warn(error); }
  }
  return page;
}

export const newestFirst = (rows) => rows.sort((a, b) => b.endedAt - a.endedAt || a.id.localeCompare(b.id));
// Only the material and accepted progress travel with a paused exercise.
export function portableDraft(draft) {
  const prompt = draft?.prompt;
  const sources = prompt?.sources;
  if (!safeText(prompt?.text, 8192) || !prompt.text.trim() || !safeText(prompt.title, 240) || !prompt.title.trim() ||
      (prompt.id !== undefined && (typeof prompt.id !== 'string' || !safeId.test(prompt.id))) ||
      (draft.difficulty !== undefined && !Object.hasOwn(difficultyNames, draft.difficulty)) ||
      draft.updatedAt > 8.64e15 || draft.elapsedMs > 8.64e15 ||
      (draft.record?.mistake !== undefined && typeof draft.record.mistake !== 'boolean') ||
      (sources !== undefined && (!Array.isArray(sources) || sources.length > 4 ||
        readingSources(prompt).length !== sources.length || sources.some((source) => source.length !== 2))) ||
      !validDraft(draft)) throw new Error('待续单练的题目或进度有误，请重新导出备份。');
  const mistakes = checkedMistakes(draft.record.mistakes, draft.record.errors);
  const {id, number, revision, elapsedMs, updatedAt} = draft;
  const {position, errors, edit} = draft.record;
  return {id, number, revision, elapsedMs, updatedAt, difficulty:difficultyOf(draft.difficulty),
    prompt:{id:prompt.id ?? 'restored', title:prompt.title, text:prompt.text,
      ...(prompt.skipEnglish === true && {skipEnglish:true}),
      ...(sources?.length && {sources:sources.map(([title, rev]) => [title, rev])}),
      ...(prompt.reviewChars && {reviewChars:[...prompt.reviewChars]}), ...(prompt.reviewSource && {reviewSource:prompt.reviewSource})},
    record:{position, errors, edit, mistake:draft.record.mistake ?? Boolean(draft.record.wrong), ...(mistakes?.length && {mistakes})}};
}

export function makeBackup(rows, drafts = []) {
  const records = rows.map(validateEntry);
  const version = drafts.length ? 3 : records.some((r) => r.mistakes?.length || r.reviewChars) ? 2 : 1;
  return JSON.stringify({format:'textdesk-history', version, records, ...(version === 3 && {drafts:drafts.map(portableDraft)})});
}

export function readBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('无法读取 JSON 备份。'); }
  if (data?.format !== 'textdesk-history' || ![1, 2, 3].includes(data.version) || !Array.isArray(data.records) ||
      (data.version === 3 && !Array.isArray(data.drafts))) throw new Error('请选择文本协作台导出的战绩备份。');
  return {records:data.records.map(validateEntry), drafts:data.version === 3 ? data.drafts.map(portableDraft) : []};
}
export const parseBackup = (text) => readBackup(text).records;

export function importSummary(total, added, drafts) {
  const scores = '已合并 ' + added + ' 条，已有 ' + (total - added) + ' 条。';
  if (!drafts.length) return scores;
  const kept = drafts.filter((result) => result.status === 'existing').length;
  return scores + '待续单练已恢复 ' + (drafts.length - kept) + ' 局，已有 ' + kept + ' 局。';
}

function measuredWindow(rows) {
  const completed = rows.filter((r) => r.status === 'completed' && r.ms > 0);
  const ms = completed.reduce((sum, r) => sum + r.ms, 0);
  const count = completed.reduce((sum, r) => sum + r.count, 0);
  return { size: rows.length, measured: completed.length, average: ms ? count * 60_000 / ms : null };
}

function recentPace(completed) {
  const [latest, prior, older] = completed;
  if (!latest) return '';
  if (!prior) return '再完成一局有用时的同档录入，就能对比两次字速。';
  if (latest.endedAt === prior.endedAt || prior.endedAt === older?.endedAt) {
    return '有完赛记录在同一时刻结束，无法确定最近两次的先后。';
  }
  const before = rateLabel(prior), after = rateLabel(latest);
  const difference = Number(after) - Number(before);
  const change = difference ? '每分钟' + (difference > 0 ? '快 ' : '慢 ') + Math.abs(difference).toFixed(1) + ' 字' : '字速持平';
  return '最近两次同档完赛　' + before + ' → ' + after + ' 字/分，' + change + '。';
}

export function performanceSummary(rows, mode, difficulty) {
  const group = rows.filter((row) => row.mode === mode && row.difficulty === difficulty);
  const full = group.filter((row) => row.status === 'completed' && row.ms > 0);
  const recent = group.slice(0, 10);
  const current = measuredWindow(recent), previous = measuredWindow(group.slice(10, 20));
  return { total: group.length, average: current.average, current, previous, recent, pace:recentPace(full),
    best: full.reduce((best, row) => best === null || row.value > best.value ? row : best, null) };
}

export function trendLines({ current, previous, pace }) {
  const describe = (period, label) => label + period.size + ' 局中，有效完赛 ' + period.measured + ' 局' +
    (period.average === null ? '' : ' · 均速 ' + period.average.toFixed(1) + ' 字/分');
  if (!current.size) return ['完成两局有用时的同档录入后，可以在这里对比字速。'];
  const lines = [pace, describe(current, '最近 ')].filter(Boolean);
  if (!previous.size) return [...lines, '累计第 11 局起，可以比较前后两组均速。'];
  lines.push(describe(previous, '再往前 '));
  if (previous.average !== null && current.average !== null) {
    const difference = Number(current.average.toFixed(1)) - Number(previous.average.toFixed(1));
    lines.push(difference === 0 ? '两组均速持平' :
      '每分钟比前组' + (difference > 0 ? '快 ' : '慢 ') + Math.abs(difference).toFixed(1) + ' 字');
  } else lines.push('两组都需要有用时的完赛记录才能比较。');
  return lines;
}

export function historyResults(rows, {mode = 'all', difficulty = 'all', query = ''} = {}) {
  const scope = rows.filter((r) => (mode === 'all' || r.mode === mode) && (difficulty === 'all' || r.difficulty === difficulty));
  const normalize = (s) => s.normalize('NFKC').toLowerCase();
  const term = normalize(query.trim());
  const matches = term ? scope.filter((row) => [row.title, row.room, row.id].some((s) => normalize(s).includes(term))) : scope;
  // Speed comparisons always use one mode and level, even while browsing all records.
  const statsMode = mode === 'all' ? scope[0]?.mode ?? 'solo' : mode;
  const statsDifficulty = difficulty === 'all' ? scope[0]?.difficulty ?? 'easy' : difficulty;
  return { matches, statsMode, statsDifficulty, stats: performanceSummary(scope, statsMode, statsDifficulty) };
}

export function historyPage(matches, page = 1, anchor = '') {
  const pages = Math.max(1, Math.ceil(matches.length / historyPageSize));
  const found = anchor ? matches.findIndex((r) => r.id === anchor) : -1;
  const start = found >= 0 ? found : (Math.max(1, Math.min(page, pages)) - 1) * historyPageSize;
  return { start, page: Math.floor(start / historyPageSize) + 1, pages, rows: matches.slice(start, start + historyPageSize) };
}

export function mistakeBookPage(queue, {difficulty = 'all', query = '', page = 1} = {}) {
  const counts = {};
  for (const item of queue) counts[item.difficulty] = (counts[item.difficulty] ?? 0) + 1;
  const available = difficulty === 'all' ? queue : queue.filter((item) => item.difficulty === difficulty);
  const normalize = (s) => s.normalize('NFKC').toLowerCase();
  const term = normalize(query.trim());
  const matches = term ? [
    ...available.filter((item) => normalize(item.char) === term),
    ...available.filter((item) => normalize(item.char) !== term && normalize(item.phrase).includes(term))
  ] : available;
  return {counts, available, found:matches.length, ...historyPage(matches, page)};
}

export function recordDetail(row) {
  let time = '用时 ' + secondsLabel(row.ms) + ' 秒';
  if (row.mode === 'relay') {
    if (!row.ms) time = row.waitingTurn ? '接棒用时 —' : '未记录接棒用时';
    else {
      const partial = row.status !== 'completed' && Math.abs(speed(row.count,row.ms) - row.value) > .05;
      time = (partial ? '已完成棒用时 ' : '已记录接棒用时 ') + secondsLabel(row.ms) + ' 秒';
    }
  }
  return [dateLabel(row.endedAt) + ' · ' + historyModes[row.mode] + ' · ' + difficultyNames[row.difficulty],
    row.title + (row.room ? ' · ' + row.room : ''), resultLabel(row) + (row.place ? ' · 第 ' + row.place + ' 名' : ''),
    rateLabel(row) + ' 字/分 · 差错 ' + row.errors + ' · 正确 ' + row.count + '/' + row.total + ' 字',
    time, row.mistakes?.length ? '错字　' + mistakeLabel(row.mistakes) : '', row.awards.join(' · '), row.comment].filter(Boolean);
}

// Each connected room has one catch-up worker. Advance the cursor only after every page is saved.
export function roomRecorder(store, readPage, onError) {
  let saved = null, wanted = 0, running = false, recordedRound;
  return async (state) => {
    const last = state.historyLast ?? 0;
    if (state.round?.result && recordedRound !== state.round.id) {
      const row = personalRecord(state);
      if (row) {
        recordedRound = state.round.id;
        try { await (store.remember ? store.remember(row) : store.add([row])); }
        catch (error) { recordedRound = null; onError(error); }
      }
    }
    if (!last) return;
    wanted = Math.max(wanted, last);
    if (running || saved !== null && wanted <= saved) return;
    running = true;
    const key = state.code + '-' + state.self;
    try {
      saved ??= await store.cursor(key);
      while (saved < wanted) {
        const end = wanted;
        let before = end + 1;
        while (before && before > saved + 1) {
          const page = await readPage(before);
          const entries = page.rounds.filter((item) => item.number > saved)
            .map((item) => personalRecord(item, state.self)).filter(Boolean);
          if (entries.length) await store.add(entries);
          if (page.nextBefore && page.nextBefore >= before) throw new Error('房间往期页码无效。');
          before = page.nextBefore;
        }
        await store.setCursor(key, end);
        saved = end;
      }
    } catch (error) { if (error.name !== 'AbortError') onError(error); }
    finally { running = false; }
  };
}

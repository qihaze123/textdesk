import { mistakeLabel, reviewNextLabel, reviewStatus } from '../public/review.js';
import { compatibleResult, rateLabel, relayRankNote, resultLabel, resultMemberLabel, turnLabel } from '../public/history.js';
import { chars, nextRequiredPosition, playerTiming, progressCount, skippedTypingPositions } from '../public/rules.js';
import { arenaClock, clock, difficultyNames, difficultyOf, inputRuleNames, lobbyAction, modeNames, nextRelayTurn, nextRoundReady, raceMemberStatus, recordLabels, relayMemberStatus, reopenLobbyHint, roomRoleLabel, roundMember, submittedRaceStatus, xiaoheKeyMode } from '../public/session-labels.js';
export { clock };

const reset = '\x1b[0m';
const colors = { blue: 33, green: 35, dim: 245, red: 167 };
const segmenter = new Intl.Segmenter();

export const plain = (text) => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');
export const ink = (text, color) => color ? '\x1b[38;5;' + colors[color] + 'm' + text + reset : text;
const accent = (text) => '\x1b[1;4;97;48;5;25m' + text + reset;
const dim = (text) => ink(text, 'dim');
const cleanAnsi = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');
// Each of these characters occupies one UTF-16 unit and forms its own grapheme.
// Combining marks, emoji and other scripts use the grapheme segmenter below.
const simpleCellText = /^[\x20-\x7e·–—…›↑↓\u2500-\u257f\u3000-\u3002\u3008-\u3011\u3400-\u4dbf\u4e00-\u9fff\uff01-\uff60]*$/u;
function width(glyph) {
  if (/^[\p{M}\u200d\ufe0f]+$/u.test(glyph)) return 0;
  const code = glyph.codePointAt(0);
  return /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(glyph) ||
    (code >= 0x1100 && (code <= 0x115f || code === 0x2329 || code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff01 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || code >= 0x20000))
    ? 2 : 1;
}

export function cells(text) {
  const value = cleanAnsi(text);
  if (simpleCellText.test(value)) {
    let columns = value.length;
    for (let i = 0; i < value.length; i++) {
      if (value.charCodeAt(i) >= 0x3000) columns++;
    }
    return columns;
  }
  let count = 0;
  for (const { segment } of segmenter.segment(value)) count += width(segment);
  return count;
}

function clip(text, columns) {
  if (columns <= 0) return '';
  if (cells(text) <= columns) return text;
  let line = '', count = 0;
  const ansi = /\x1b\[[0-9;]*m/y;
  for (let i = 0; i < text.length;) {
    ansi.lastIndex = i;
    const style = ansi.exec(text);
    if (style) {
      line += style[0];
      i = ansi.lastIndex;
      continue;
    }
    const nextStyle = text.indexOf('\x1b', i);
    const chunk = nextStyle < 0 ? text.slice(i) : text.slice(i, nextStyle);
    for (const { segment } of segmenter.segment(chunk)) {
      count += width(segment);
      if (count + width(segment) >= columns) return line + '…' + reset;
      line += segment;
    }
    i += chunk.length;
  }
  return line + reset;
}

function urlLines(value, columns) {
  const lines = [];
  for (let index = 0; index < value.length; index += columns) lines.push(value.slice(index, index + columns));
  return lines;
}

function commentLines(value, columns) {
  const lines = [];
  let line = '  ', count = 2;
  for (const { segment } of segmenter.segment(plain(value))) {
    const size = width(segment);
    if (count + size > columns) {
      lines.push(dim(line));
      line = '  ';
      count = 2;
    }
    line += segment;
    count += size;
  }
  if (count > 2) lines.push(dim(line));
  return lines;
}

function promptLines(text, position, mistake, columns, skipEnglish) {
  const original = chars(plain(text));
  const skipped = skipEnglish ? skippedTypingPositions(original) : undefined;
  const cursorIndex = nextRequiredPosition(original, position, skipped);
  let row = 0, column = 0;
  let current = null;
  const lines = [''];
  original.forEach((glyph, index) => {
    const length = width(glyph);
    if (column + length > columns) {
      lines.push('');
      row++;
      column = 0;
    }
    if (index === cursorIndex) current = { row, column };
    lines[row] += skipped?.has(index) ? dim(glyph) : index < cursorIndex ? ink(glyph, 'green') : index === cursorIndex ?
      mistake ? '\x1b[1;4;97;48;5;124m' + glyph + reset : accent(glyph) : ink(glyph);
    column += length;
  });
  return { lines, current, skipsEnglish:Boolean(skipped?.size) };
}

function track(progress, total, size) {
  const done = Math.max(0, Math.min(size, Math.round(progress / total * size)));
  return ink('━'.repeat(done), 'green') + dim('─'.repeat(size - done));
}

function lobby(state) {
  const lines = [ink('协作成员', 'blue') + '   ' + dim('会话编号 ' + plain(state.code).toUpperCase())];
  for (let seat = 0; seat < 8; seat++) {
    const member = state.members.find((entry) => entry.seat === seat);
    const number = String(seat + 1).padStart(2, '0');
    if (!member) {
      lines.push(dim(number + '  ○ 可加入'));
      continue;
    }
    const status = member.online ? member.ready ? '已就绪' : '待就绪' : '已离线';
    const label = member.id === state.host ? ' · 主持人' : '';
    lines.push(dim(number) + '  ' + ink(member.online ? '●' : '○', member.ready ? 'green' : 'blue') +
      ' ' + plain(member.name) + (member.id === state.self ? '（你）' : '') + dim('  ' + status + label));
  }
  const watchers = state.members.filter((entry) => entry.seat === null && entry.online);
  lines.push('', ink('查看成员', 'blue') + dim('  ' + (watchers.map((entry) => plain(entry.name)).join('、') || '暂无')));
  const seated = state.members.filter((entry) => entry.seat !== null);
  lines.push(dim(seated.length < 2 ? '至少需要两位录入成员。' : seated.every((m) => m.online && m.ready) ?
    '成员已就绪，等待主持人开始。' : '录入成员全部在线且就绪后即可开始。'));
  return lines;
}

function memberRows({ state, drafts, typing }, columns) {
  const { mode, records, roster, turns, active, prompt } = state.round;
  const race = mode === 'race';
  const skipEnglish = prompt.skipEnglish === true;
  const order = race ? [...roster].sort((a, b) => (records[a].order ?? Infinity) - (records[b].order ?? Infinity) ||
    records[b].position - records[a].position) : roster;
  const total = race ? progressCount(prompt.text, Infinity, skipEnglish) : 2;
  const bars = columns >= 54 ? 10 : columns >= 27 ? 5 : 0;
  return order.map((id, index) => {
    const member = roundMember(state, id);
    const record = records?.[id];
    const position = race ? progressCount(prompt.text, id === state.self && typing ? typing.position : record.position, skipEnglish) :
      turns.filter((turn) => turn.player === id && turn.status === 'done').length;
    const prefix = dim(String(index + 1).padStart(2, '0')) + ' ' +
      (bars ? track(position, total, bars) + ' ' : '') + position + '/' + total + ' ';
    const name = plain(member?.name ?? '成员');
    const composable = state.phase === 'playing' && member?.online && (race ? record.doneAt == null : turns[active].player === id);
    const draft = composable ? plain(drafts.get(id)?.text) : '';
    const free = columns - cells(prefix);
    if (draft) {
      const draftSpace = Math.max(1, Math.min(free - 2, Math.max(5, Math.floor(free * .6))));
      const shown = clip(draft, draftSpace);
      const nameSpace = free - cells(shown) - 1;
      const status = nameSpace >= 15 ? ' 组字中' : '';
      return prefix + clip(name, nameSpace - cells(status)) + dim(status) + ' ' + ink(shown, 'blue');
    }
    const note = !member ? '已离线' : race ? raceMemberStatus(state,member,position) : relayMemberStatus(state.round,member,position);
    const remaining = free - cells(note) - 1;
    return prefix + (remaining >= 4 ? clip(name, remaining) + ' ' + dim(note) : clip(name, free));
  });
}

// Clock ticks and remote progress often leave the visible prompt unchanged.
const promptCache = new WeakMap();
function visiblePrompt(view, text, position, mistake, columns, skipEnglish) {
  const saved = promptCache.get(view);
  if (saved && saved.text === text && saved.position === position && saved.mistake === mistake &&
      saved.columns === columns && saved.skipEnglish === skipEnglish) return saved.layout;
  const layout = promptLines(text, position, mistake, columns, skipEnglish);
  promptCache.set(view, { text, position, mistake, columns, skipEnglish, layout });
  return layout;
}

function arena(view, columns, maxBody) {
  const { state, typing, drafts, selected, now, cheer, connected } = view;
  const { round } = state;
  const skipEnglish = round.prompt.skipEnglish === true;
  const race = round.mode === 'race';
  const active = round.turns?.[round.active];
  const member = (id) => roundMember(state, id);
  const id = race ? round.roster.includes(state.self) ? state.self :
    round.roster.includes(selected) ? selected : round.roster[0] : active.player;
  const record = race ? round.records[id] : active;
  const text = race ? round.prompt.text : round.prompt.lines[round.active];
  const position = typing?.position ?? record.position;
  const mistake = typing?.mistake ?? false;
  const time = ink(arenaClock(state, now), 'green');
  const countdown = state.phase === 'countdown';
  const status = countdown ? '即将开始 · ' + Math.max(1, Math.ceil((round.startAt - now) / 1000)) :
    state.practice ? '练习中' : race ? id !== state.self ? '仅查看 · ' + plain(member(id)?.name) :
      record.doneAt != null ? submittedRaceStatus(state) : '并行录入' :
      id === state.self ? '请录入当前段' : '当前处理人 ' + plain(member(id)?.name);
  const label = race ? plain(round.prompt.title) : '第 ' + (round.active + 1) + ' / ' + round.turns.length + ' 段';
  const caption = race ? progressCount(text, position, skipEnglish) + ' / ' + progressCount(text, Infinity, skipEnglish) + ' 字符' :
    clock(now - active.startAt) + ' 本段';
  const heading = ink(plain(status), 'blue');
  const lines = [(state.practice ? heading + '   ' + time : time + '   ' + heading) + '  ' + dim(difficultyNames[difficultyOf(round.difficulty)])];
  const keyed = view.composer?.mode === xiaoheKeyMode || round.inputRule === xiaoheKeyMode;
  if (maxBody >= 8) lines.push(dim(label + '  ·  ' + caption + (keyed ? '  ·  小鹤键位' : '')), '');
  const prompt = visiblePrompt(view, text, position, mistake, columns, skipEnglish);
  const inputActive = Boolean(typing && prompt.current);
  const candidateRows = keyed ? 0 : maxBody >= 5 ? 2 : 1;
  const compactBoard = !state.practice && maxBody < 11;
  const boardSpace = !state.practice && maxBody >= 6 ? 2 : 0;
  const reserved = inputActive ? candidateRows + 1 + boardSpace : compactBoard || maxBody >= 8 ? 2 : 1;
  const maxPromptRows = Math.min(5, Math.max(1, maxBody - lines.length - reserved));
  const currentRow = prompt.current?.row ?? prompt.lines.length - 1;
  const skip = Math.max(0, currentRow - maxPromptRows + 1);
  const afterInput = inputActive ? currentRow + 1 : skip + maxPromptRows;
  lines.push(...prompt.lines.slice(skip, afterInput));
  const composer = inputActive ? view.composer : null;
  let cursor = null;
  if (inputActive) {
    const draft = clip(composer?.draft ?? '', columns - 3);
    const draftWidth = cells(draft);
    const indent = Math.max(0, Math.min(prompt.current.column - 2, columns - draftWidth - 3));
    cursor = { row: lines.length, column: indent + 2 + draftWidth };
    lines.push(' '.repeat(indent) + dim('› ') + ink(draft, 'blue'));
    const labels = composer?.choices?.map((word, i) => (i + 1) + ' ' + word) ?? [];
    if (candidateRows && composer?.code && !labels.length) labels.push('暂无候选，可继续输入或退格。');
    const totalWidth = cells(labels.join('  '));
    const widest = Math.max(0, ...labels.map(cells));
    const needed = candidateRows === 1 ? totalWidth : Math.min(totalWidth, Math.ceil((totalWidth + widest) / 2));
    const candidateIndent = Math.min(indent, Math.max(0, columns - needed));
    const candidateWidth = columns - candidateIndent;
    const rows = [''];
    for (const label of labels) {
      const next = [rows.at(-1), label].filter(Boolean).join('  ');
      if (cells(next) > candidateWidth && rows.at(-1) && rows.length < candidateRows) rows.push(label);
      else rows[rows.length - 1] = next;
    }
    for (let i = 0; i < candidateRows; i++) lines.push(rows[i] ? ' '.repeat(candidateIndent) + dim(rows[i]) : '');
    lines.push(...prompt.lines.slice(afterInput, skip + maxPromptRows));
  }
  const pinned = cursor ? lines.length : 0;
  const members = state.practice ? [] : memberRows(view, columns);
  if (compactBoard) lines.push(...members);
  const draft = plain(drafts.get(id)?.text);
  if (!cursor && maxBody >= 8) lines.push('');
  lines.push(composer?.mode === xiaoheKeyMode ? dim(mistake ? '键码有误，重打当前字。' : '小鹤键位 · 两键匹配自动过字') :
    composer ? dim((composer.mode === 'xiaohe' ? '小鹤双拼' : '全拼') + ' · 空格 / 1–5 选字' +
    (composer.pages > 1 ? ' · -/= 翻页 ' + (composer.page + 1) + '/' + composer.pages : ' · Esc 清空')) :
    draft ? ink('组字 ' + draft, 'blue') : mistake ? ink('直接重输当前字。', 'red') :
    state.practice && round.startAt === null ? dim(state.typing?.edit ? '已恢复进度，继续打字后计时。' : '正式上屏即判字，第一次输入开始计时。') :
      typing ? dim(prompt.skipsEnglish ? '英文自动跳过 · Ctrl+G 可选小鹤双拼' : 'Ctrl+G 可选小鹤双拼，让成员看到你的组字。') : disconnectedHelp(connected, cheer));

  if (!race) {
    const next = nextRelayTurn(round);
    lines.push(ink(next ? '下一位  ' + plain(member(next.player)?.name) : '当前为最后一段', 'green'));
    for (const [index, turn] of round.turns.slice(0, round.active).entries()) {
      lines.push(dim((turn.status === 'skipped' ? '跳过  ' : '完成  ') + plain(round.prompt.lines[index])));
    }
  }
  if (!state.practice && !compactBoard) lines.push('', ink('进度明细', 'blue'), ...members);
  if (cheer && (typing || draft)) lines.push(ink(plain(cheer), 'green'));
  return { lines, cursor, pinned };
}

function disconnectedHelp(connected, cheer) {
  return dim(cheer || (connected ? 'Ctrl+G 打开操作' : '重连后会恢复服务端确认的进度'));
}

export function reportLines(state, columns = 75) {
  const { result, prompt, mode, finishReason } = state.round;
  const difficulty = difficultyNames[difficultyOf(state.round.difficulty)];
  const lines = [ink(state.practice ? '练习记录' : '录入记录', 'blue'),
    plain(state.practice ? prompt.title : state.name)];
  if (state.practice) {
    lines.push('', ink(result.full ? '已完成' : '未完成', 'green') + '  ·  ' + difficulty + '  ·  正确 ' + result.count + ' / ' + result.total + ' 字',
      '用时 ' + clock(result.ms, true), '正确字/分 ' + rateLabel(result), '差错 ' + result.errors);
    if (result.mistakes?.length) lines.push(...commentLines('易错字　' + mistakeLabel(result.mistakes), columns));
    if (prompt.reviewChars && result.full) {
      const clean = prompt.reviewChars.filter((c) => !result.mistakes?.some((m) => m.char === c)).length;
      lines.push('本轮练清 ' + clean + ' / ' + prompt.reviewChars.length + ' 个目标字');
    }
    if (result.comment) lines.push('', ...commentLines(result.comment, columns));
    return lines;
  }
  lines.push(dim(modeNames[mode] + '  ·  ' + difficulty + '  ·  总用时 ' + clock(result.ms, true) +
    (finishReason === 'host' ? '  ·  已由主持人结束' : finishReason === 'timeout' ? '  ·  已到时结束' : '')), '',
    ink('提交明细', 'blue'));
  if (mode === 'relay') lines.push(...commentLines(relayRankNote, columns));
  const { ranking } = compatibleResult(state.round);
  for (const row of ranking) {
    const timing = playerTiming(row);
    lines.push(ink(row.place ? '#' + row.place : '—', row.place ? 'green' : 'dim') + '  ' +
      plain(resultMemberLabel(row, ranking, state.self)) + (row.full ? '' : '（' + resultLabel(row) + '）'),
      '    ' + (timing.ms ? clock(timing.ms, true) + '  ·  ' + rateLabel(timing) + ' 字/分' : '—') + '  ·  差错 ' + row.errors);
    if (!row.full) lines.push('    正确 ' + timing.count + '/' + row.total + ' 字');
    if (row.mainAward) lines.push(ink('  ' + plain(row.mainAward.label), 'blue'));
    if (row.comment) lines.push(...commentLines(row.comment, columns));
    for (const turn of row.turns ?? []) {
      lines.push(dim('    第 ' + (turn.index + 1) + ' 段  ' + turnLabel(turn) +
        (turn.ms ? '  ·  ' + clock(turn.ms, true) : '') + (turn.status === 'done' ? '  ·  ' + turn.value.toFixed(1) + ' 字/分' : '')));
    }
  }
  if (result.awards.length) lines.push('', ink('处理摘要', 'blue'));
  for (const award of result.awards) {
    const label = award.label ?? (mode === 'relay' && award.kind === 'lightning' ? '录入速率最高' : recordLabels[award.kind]);
    if (label) {
      lines.push(ink(plain(label), 'green') + '  ' + plain(resultMemberLabel(award, ranking, state.self)));
      if (award.label && award.reason) lines.push(...commentLines(award.reason, columns));
    }
  }
  return lines;
}

export function screen(view, terminalColumns, terminalRows) {
  if (terminalColumns < 22 || terminalRows < 9) {
    return { lines: ['窗口太小，请放大。'].map((line) => clip(line, Math.max(1, terminalColumns - 1))),
      cursor: null, scrollLimit: 0 };
  }
  const columns = Math.max(1, terminalColumns - 5);
  const room = view.state;
  const overlay = view.overlay;
  const report = view.report && room?.phase === 'results' && !overlay;
  const headTitle = room ? plain(room.name) : '工作区';
  const header = report ? [] : [ink('文本协作台', 'blue') + dim('  /  ') + ink(headTitle),
    dim('─'.repeat(columns))];
  const maxBody = terminalRows - header.length - 3;
  let body = [], cursor = null, pinned = 0;
  let footer = 'Ctrl+G 操作  ·  Ctrl+C 退出';
  let offset = 0;
  if (overlay?.kind === 'menu') {
    body = [ink(plain(overlay.title), 'blue'), ...overlay.items.map((item, index) =>
      ink(item.key ?? '·', 'green') + '  ' + (index === overlay.index ? ink(plain(item.label), 'blue') : ink(plain(item.label))))];
    offset = Math.max(0, overlay.index - maxBody + 2);
    footer = '数字或字母选择  ·  ↑↓ / 回车  ·  Esc 返回';
  } else if (overlay?.kind === 'field') {
    const visible = chars(plain(overlay.value));
    while (visible.length && cells(visible.join('')) > columns - 4) visible.shift();
    const value = visible.join('');
    body = [ink(overlay.label, 'blue'), dim('› ') + value, '', dim(overlay.hint ?? '')];
    cursor = { row: 1, column: 2 + cells(value) };
    footer = '回车确认  ·  Esc 返回';
  } else if (overlay?.kind === 'text') {
    body = [ink(overlay.title, 'blue'), '', ...urlLines(plain(overlay.value), columns)];
    footer = (overlay.terminalInvite ? 'T 发给朋友的终端命令  ·  ' : '') + '↑↓ 翻看  ·  Esc 返回';
  } else if (overlay?.kind === 'details') {
    body = [ink(plain(overlay.title), 'blue'), ...overlay.lines(columns).flatMap((line) => cells(line) > columns ? commentLines(cleanAnsi(line), columns) : [line])];
    footer = (overlay.review ? 'R ' + overlay.review.label + '  ·  ' : '') +
      (overlay.performance ? 'P 本档表现  ·  ' : '') + '↑↓ 翻看  ·  Esc 返回';
  } else if (overlay?.kind === 'progress') {
    body = [ink(arenaClock(room, view.now), 'green') + '  ' + ink('成员进度', 'blue'), ...memberRows(view, columns)];
    pinned = 1;
    footer = '↑↓ 翻看  ·  Esc 返回';
  } else if (!room) {
    body = [ink('正在连接…', 'blue'), dim('连接成功后将显示会话及成员信息。')];
  } else if (room.phase === 'lobby') {
    const self = room.members.find((member) => member.id === room.self);
    const role = roomRoleLabel(room,self,view.connected);
    const invite = view.invite ? [ink('发给朋友的房间地址', 'blue'), ...urlLines(plain(view.invite), columns)] : [];
    const rule = room.inputRule === xiaoheKeyMode ? '  ·  ' + inputRuleNames[xiaoheKeyMode] : '';
    body = [dim(role + '  ·  ' + modeNames[room.mode] + '  ·  ' + difficultyNames[difficultyOf(room.difficulty)] + rule), ...invite, '', ...lobby(room)];
    pinned = 1;
    const action = view.connected && lobbyAction(room);
    footer = (action === 'ready' ? '回车就绪  ·  ' : action === 'start' ? '回车开始  ·  ' : '') + 'I 邀请  ·  Ctrl+G 操作';
  } else if (room.phase === 'results') {
    body = reportLines(room, columns);
    const next = nextRoundReady(room);
    const status = reopenLobbyHint(room) || next?.status;
    if (!report && status) body.unshift(...commentLines(status,columns), '');
    if (view.reviewSet) body.push('', reviewStatus(view.reviewSet));
    const review = view.reviewSet && (reviewNextLabel(view.reviewSet) || (view.reviewSet.original?.length ? '重练一组原句' : ''));
    const ownResult = room.practice || room.round.result.ranking.some((row) => row.id === room.self);
    footer = report ? '↑↓ 翻看  ·  Esc 退出简洁视图' : (ownResult ? 'M 本局战绩  ·  ' : '') + (review ? 'R ' + review + '  ·  ' : '') +
      (room.reopenLobby === 'open' ? 'Ctrl+G 重开原房大厅  ·  ↑↓ 翻看' : '↑↓ 翻看  ·  Ctrl+G 操作  ·  Ctrl+C 退出');
    if (!report && view.connected && next) {
      footer = (next.canStart ? '回车开始下一局  ·  ' : '') + (next.canVote ? 'N ' + next.label + '  ·  ' : '') + footer;
    }
  } else {
    ({ lines: body, cursor, pinned } = arena(view, columns, maxBody));
    if (room.phase === 'playing') footer = (room.practice ? 'Ctrl+G 暂停 / 操作  ·  ↑↓ 翻看' : '↑↓ 翻看  ·  Ctrl+G 操作') + '  ·  Ctrl+C 退出';
  }
  const scrollable = !overlay || ['progress', 'details', 'text'].includes(overlay.kind);
  const scrollLimit = scrollable && pinned < maxBody ? Math.max(0, body.length - maxBody) : 0;
  if (scrollable) offset = Math.min(view.scroll, scrollLimit);
  const sliced = [...body.slice(0, pinned), ...body.slice(pinned + offset, offset + maxBody)];
  if (scrollLimit || offset > 0) footer += '  [' + (offset + pinned + 1) + '–' + (offset + sliced.length) + '/' + body.length + ']';
  const message = view.message || overlay?.notice;
  const status = message ? ink(plain(message), 'blue') :
    !view.connected && (room && !room.practice || !room && !overlay) ? ink('正在恢复会话连接…', 'red') :
    room?.storagePending ? ink('房间进度正在等待存盘，服务会自动重试。', 'red') : '';
  const lines = [...header, ...sliced, '', status, dim(footer)].map((line) =>
    '  ' + clip(line, columns));
  const cursorRow = cursor && (cursor.row < pinned ? cursor.row : cursor.row - offset);
  if (cursor && cursorRow >= 0 && cursorRow < sliced.length) {
    cursor = { row: header.length + cursorRow + 1, column: Math.min(columns, cursor.column) + 3 };
  } else cursor = null;
  return { lines, cursor, scrollLimit };
}

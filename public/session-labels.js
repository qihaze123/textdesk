export const capacity = 8;
export const modeNames = { race: '并行录入', relay: '分段交接' };
export const difficultyNames = { easy: '简单', medium: '中级', hard: '高级', devil: '魔鬼' };
export const difficultyOf = (value) => Object.hasOwn(difficultyNames, value) ? value : 'easy';
export const reactions = { clap: '已阅', spark: '进度良好', cheer: '继续处理' };
export const recordLabels = {
  lightning: '优先提交', clean: '无差错提交', turtle: '最后提交', steady: '分段速率最接近'
};
export const inputModes = { system: '系统输入法', xiaohe: '小鹤双拼', pinyin: '全拼' };
export const xiaoheKeyMode = 'xiaohe-keys';
export const inputRuleNames = { text: '文字录入', [xiaoheKeyMode]: '小鹤键位' };
export const inputRuleOf = (value) => Object.hasOwn(inputRuleNames, value) ? value : 'text';

export function memberChoiceLabel(member, members) {
  const role = member.seat === null ? '查看者' : '座位 ' + (member.seat + 1);
  const sameName = member.seat === null && members.some((other) =>
    other.id !== member.id && other.seat === null && other.name === member.name);
  return member.name + ' · ' + role + (sameName ? ' ' + member.id.slice(0, 6) : '') + (member.online ? '' : ' · 离线');
}

export function roundMember(state, id) {
  return state.members.find((member) => member.id === id) ?? state.round?.removed?.[id];
}

export const nextRelayTurn = (round) => round.turns?.find((turn, index) =>
  index > round.active && (turn.status === 'waiting' || turn.status === undefined));

export const readingCredit = '中文维基百科贡献者 · 简体节选与分段';
export const readingLicense = 'https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hans';

export function readingSources(prompt) {
  if (!Array.isArray(prompt?.sources)) return [];
  return prompt.sources.slice(0, 4).filter((source) => Array.isArray(source) &&
    typeof source[0] === 'string' && /^[\p{Script=Han}·]{1,40}$/u.test(source[0]) &&
    Number.isSafeInteger(source[1]) && source[1] > 0).map(([title, revision]) =>
      ({title, url:'https://zh.wikipedia.org/wiki/Special:PermanentLink/' + revision}));
}

const elapsedTenths = (ms) => Math.round(Math.max(0, ms) / 100);
export const secondsLabel = (ms) => (elapsedTenths(ms) / 10).toFixed(1);

export function clock(ms, decimals = false) {
  const tenths = elapsedTenths(ms);
  const seconds = decimals ? Math.floor(tenths / 10) : Math.floor(Math.max(0, ms) / 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60) + (decimals ? '.' + tenths % 10 : '');
}

export function arenaClock(state, now) {
  const round = state.round;
  if (state.practice || !Number.isFinite(round.endAt)) {
    return clock(round.startAt == null ? round.elapsedMs ?? 0 : now - round.startAt);
  }
  const countdown = state.phase === 'countdown';
  const remaining = round.endAt - (countdown ? round.startAt : now);
  return (countdown ? '限时 ' : '剩余 ') + clock(Math.ceil(remaining / 1000) * 1000);
}

export function raceMemberStatus(state, member, position) {
  if (state.round.removed?.[member.id]) return '已移出';
  const record = state.round.records[member.id];
  if (record.doneAt != null) return '已提交 ' + clock(record.doneAt - state.round.startAt, true);
  if (!member.online) return '已离线';
  if (state.phase === 'countdown') return '已就绪';
  return (position ?? record.position) > 0 || record.errors > 0 ? '已动笔' : '待起笔';
}

export function relayMemberStatus(round, member, completed) {
  if (round.removed?.[member.id]) return '已移出';
  if (round.turns[round.active]?.player === member.id) return member.online ? '轮到录入' : '等候重连';
  if (nextRelayTurn(round)?.player === member.id) return member.online ? '下一位' : '下一位 · 已离线';
  if (completed === 2) return '已提交';
  return member.online ? '待处理' : '已离线';
}

export function submittedRaceStatus(state) {
  const records = state.round.records;
  const waiting = state.members.filter((m) => records[m.id] && records[m.id].doneAt == null);
  if (!waiting.length) return '已提交';
  if (waiting.length === 1) return '已提交 · 等待 ' + waiting[0].name + (waiting[0].online ? ' 提交' : ' 重连');
  const offline = waiting.filter((member) => !member.online).length;
  return '已提交 · 等待 ' + waiting.length + ' 位成员提交' + (offline ? '，其中 ' + offline + ' 位离线' : '');
}

export function allReady(seated) {
  return seated.length >= 2 && seated.every((member) => member.ready && member.online);
}

export function roomRoleLabel(state, member, connected) {
  const role = state.self === state.host ? '主持人' : member?.seat == null ? '查看者' : '录入成员';
  if (state.phase !== 'lobby' || member?.seat == null) return role;
  const status = !connected ? '重连中' : !member.online ? '已离线' : member.ready ? '已就绪' : '待就绪';
  return String(member.seat + 1).padStart(2,'0') + '号位 ' + status + ' · ' + role;
}

export function playerTurnStarting(previous, state) {
  const round = state.round;
  if (!previous || state.practice || !round?.roster.includes(state.self)) return false;
  const newRound = round.id !== previous.round?.id;
  if (state.phase === 'countdown') return newRound || previous.phase !== 'countdown';
  if (state.phase !== 'playing') return false;
  const starting = newRound || previous.phase !== 'playing';
  if (round.mode === 'race') return starting && round.records[state.self]?.doneAt == null;
  return round.turns[round.active]?.player === state.self && (starting || round.active !== previous.round?.active);
}

export function nextRoundReady(state) {
  if (state.phase !== 'results' || !Array.isArray(state.nextReady) || !state.round?.id) return null;
  const seats = state.members.filter((member) => member.seat !== null);
  const waiting = seats.filter((member) => !member.online || !state.nextReady.includes(member.id));
  const self = seats.find((member) => member.id === state.self);
  const signed = state.nextReady.includes(state.self);
  const complete = seats.length >= 2 && !waiting.length;
  let status = '下一局就绪 ' + (seats.length - waiting.length) + '/' + seats.length;
  if (complete) status += ' · 等待主持人开始';
  else if (waiting.length === 1) status += ' · 等待 ' + waiting[0].name + (waiting[0].online ? '' : ' 重连');
  return {status, canVote:Boolean(self?.online && state.round.roster.includes(self.id)), signed,
    canStart:state.host === state.self && complete, label:signed ? '取消下一局就绪' : '准备下一局'};
}

export function reopenLobbyHint(state) {
  if (state.reopenLobby === 'waiting') return '主持人和录入成员已离线。等候重连满 45 秒后可重开大厅。';
  if (state.reopenLobby === 'open') return '重开后可继续使用原邀请，上一局成绩可在「房间往期」查看。';
  return '';
}

export function lobbyAction(state) {
  const seated = state.members.filter((member) => member.seat !== null);
  if (state.self === state.host && allReady(seated)) return 'start';
  if (seated.some((member) => member.id === state.self && member.online && !member.ready)) return 'ready';
  return null;
}

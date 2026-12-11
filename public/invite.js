import { capacity, modeNames } from './session-labels.js';

const codePattern = /^[a-z0-9]{10}$/;
const pathPattern = /^\/r\/([a-z0-9]{10})\/?$/i;
const commandPattern = /^textdesk\s+join\s+(?:(--watch)\s+)?(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"']+))(?:\s+(--watch))?$/i;
const inviteHelp = '请输入完整邀请链接、10 位会话编号，或网页复制的终端加入命令。';

// These origins can be placed literally in both a quoted shell argument and cmd.exe.
export function terminalInstallCommand(origin) {
  return /^https?:\/\/(?:[a-z\d._-]+|\[[\da-f:]+\])(?::\d+)?$/i.test(origin)
    ? 'npm install -g "' + origin + '/textdesk.tgz"' : null;
}

export function terminalInviteCommands({origin, code, watch}) {
  const install = terminalInstallCommand(origin);
  if (!install || !codePattern.test(code)) return null;
  const link = origin + invitePath({code, watch});
  const installed = 'textdesk join "' + link + '"';
  return {
    installed,
    posix: install + ' && ' + installed,
    windows: 'cmd /d /c "npm install -g ' + origin + '/textdesk.tgz && textdesk join ' + link + '"'
  };
}

export function inviteTarget(value, defaultOrigin) {
  let raw = String(value ?? '').trim();
  const firstUse = / && textdesk join "?(https?:\/\/[^"\s]+)"$/.exec(raw);
  if (firstUse) {
    const target = inviteTarget(firstUse[1]);
    const commands = terminalInviteCommands(target);
    if (commands && (raw === commands.posix || raw === commands.windows)) return target;
    throw new Error(inviteHelp);
  }
  const command = commandPattern.exec(raw);
  let watch = false;
  if (command) {
    raw = command[2] ?? command[3] ?? command[4];
    watch = Boolean(command[1] || command[5]);
  }
  const code = raw.toLowerCase();
  if (codePattern.test(code)) return { origin: defaultOrigin, code, ...(watch && { watch: true }) };
  try {
    let url;
    if (/^\/r\//i.test(raw)) url = new URL(raw, defaultOrigin);
    else if (/^(?:localhost|\[[a-f\d:]+\]|[a-z\d-]+(?:\.[a-z\d-]+)+)(?::\d+)?\/r\//i.test(raw)) {
      url = new URL('//' + raw, defaultOrigin);
    } else url = new URL(raw);
    const room = pathPattern.exec(url.pathname);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && room) {
      watch ||= url.searchParams.get('watch') === '1';
      return { origin: url.origin, code: room[1].toLowerCase(), ...(watch && { watch: true }) };
    }
  } catch { /* Present the same input help for incomplete links. */ }
  throw new Error(inviteHelp);
}

export const roomSlot = (code, watch = false) => code + (watch ? '?watch=1' : '');
export const invitePath = (target) => '/r/' + roomSlot(target.code, target.watch);

export function seatUnavailable({phase, occupied, mayReopen}) {
  if (phase === 'results' && mayReopen) return '本局已结算。选「仅查看」，原成员离线满 45 秒可重开原房大厅。';
  if (phase === 'results') return '本局已结算。可以先看成绩，下一局开放后再入座。';
  if (phase !== 'lobby') return '本局已开始。可以先看实时进度，下一局开放后再入座。';
  return occupied >= capacity ? '八个座位都已坐满。可以先查看，有空位后再加入录入。' : '';
}

function waitForRetry(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, {once:true});
  });
}

export async function watchAvailability(initial, {read, update, offline, signal, refresh = false}) {
  let previous = initial, failures = 0;
  let delay = refresh || initial.availability ? 0 : 3000;
  const fields = ['name','phase','occupied','mode','difficulty','entryGeneration','entryRetry','availability'];
  while (!signal.aborted) {
    if (delay) await waitForRetry(delay, signal);
    if (signal.aborted) return;
    const start = Date.now();
    let next;
    try {
      const query = previous.availability && !refresh && !failures ? '?waitFor=' + encodeURIComponent(previous.availability) : '';
      next = await read(query, signal);
      if (next?.code !== initial.code || !Object.hasOwn(modeNames, next.mode) || !Number.isSafeInteger(next.occupied) ||
          next.occupied < 0 || next.occupied > capacity || !['lobby','countdown','playing','results'].includes(next.phase)) {
        throw new Error('暂时无法读取座位变化。');
      }
    } catch (error) {
      if (signal.aborted) return;
      if (!failures) offline(error);
      delay = Math.min(8000, 700 * 2 ** Math.min(failures++, 4));
      continue;
    }
    if (signal.aborted) return;
    if (refresh || failures || fields.some((key) => previous[key] !== next[key])) update(next);
    // Older or busy services can return unchanged metadata immediately.
    delay = !next.availability || !refresh && !failures && next.availability === previous.availability && Date.now() - start < 1000 ? 3000 : 0;
    refresh = false;
    failures = 0;
    previous = next;
  }
}

export function recentRooms(links, visitFor, last) {
  const rows = [];
  for (const link of new Set(links)) {
    let target;
    try { target = inviteTarget(link); } catch { continue; }
    if (link !== target.origin + invitePath(target)) continue;
    const saved = visitFor(link);
    const name = typeof saved?.name === 'string' ? Array.from(saved.name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()).slice(0,24).join('') : '';
    rows.push({link, code:target.code, host:new URL(link).host, ...(target.watch && {watch:true}), name:name || '房间 ' + target.code,
      visitedAt:Number.isSafeInteger(saved?.at) ? saved.at : 0});
  }
  rows.sort((a,b) => Number(b.link === last) - Number(a.link === last) ||
    b.visitedAt - a.visitedAt || a.link.localeCompare(b.link));
  const seen = new Set();
  return rows.filter((row) => {
    const room = row.link.split('?')[0];
    if (seen.has(room)) return false;
    seen.add(room); return true;
  });
}

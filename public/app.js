import { acceptsDraft, chars, judgeBuffer, maxCommitLength, nextInputSequence, nextRequiredPosition, playerTiming, progressCount, skippedTypingPositions } from './rules.js';
import { acknowledgeRun, deviceStore, tabStore, journal, practiceKey, recoverHistory, rotatePractice, savedDraft, savedRunId, savePractice, watchDrafts } from './browser-history.js';
import { EditOutbox } from './edit-outbox.js';
import { browserEditStore, roomEditJournal } from './room-edit-journal.js';
import { invitePath, inviteTarget, recentRooms, roomSlot, seatUnavailable, terminalInstallCommand, terminalInviteCommands, watchAvailability } from './invite.js';
import { browserEntryRequests, confirmedEntry, entryLabel, entryPath, entryPrefix, entryRejected, newEntry } from './entry-request.js';
import { isReviewChar, mistakeLabel, reviewPlan, reviewSet, reviewStatus } from './review.js';
import { compatibleResult, groupPath, personalRecord, rateLabel, receiptId, receiptPath, recoverPastPage, relayRankNote, resultLabel, resultMemberLabel, runPath, roomRecorder, turnLabel } from './history.js';
import { draftLabel, showDraftLinks, readReviewRows, reviewPath, showHistory, showReceipt, showReviewActions, showRoomHistory, showRoomReceipt } from './history-view.js';
import { allReady, arenaClock, clock, difficultyNames, difficultyOf, inputModes, inputRuleNames, inputRuleOf, memberChoiceLabel, modeNames, nextRelayTurn, nextRoundReady, playerTurnStarting, raceMemberStatus, reactions as cheerNames, readingCredit, readingLicense, readingSources, recordLabels, relayMemberStatus, reopenLobbyHint, roomRoleLabel, roundMember, submittedRaceStatus, xiaoheKeyMode } from './session-labels.js';

const game = document.getElementById('night-game');
const look = (id) => game.querySelector('#' + id);
const app = look('app');
const portal = look('portal');
const foot = look('site-foot');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const narrow = matchMedia('(max-width: 760px)');
const touchInput = matchMedia('(pointer: coarse)');
const modes = {
  race: { title: modeNames.race, description: '成员独立录入同一份材料，实时核对提交进度。' },
  relay: { title: modeNames.relay, description: '按成员顺序处理文本段落，完成后自动交给下一位。' }
};
const roomPath = /^\/r\/([a-z0-9]{10})\/?$/i;
const encode = (value = '') => String(value).replace(/[&<>"']/g, (c) =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);

let Practice;
async function loadPractice() {
  Practice ??= (await import('./practice.js')).Practice;
}
const offlineService = window.isSecureContext ? navigator.serviceWorker : null;
let preparingOffline = false, offlineStatus = '';
function updateOfflineStatus(label) {
  offlineStatus = label;
  display(look('offline-status'), label ? ' · ' + label : '');
}
function hasOfflinePractice() {
  return offlineService?.controller?.scriptURL === location.origin + '/offline-worker.js';
}
function prepareOfflinePractice() {
  if (!offlineService || preparingOffline || hasOfflinePractice()) return;
  preparingOffline = true;
  updateOfflineStatus('正在准备离线题库');
  const failed = () => { preparingOffline = false; updateOfflineStatus('离线题库未就绪'); };
  offlineService.register('/offline-worker.js', {updateViaCache:'none'}).then((registration) => {
    const worker = registration.installing;
    if (worker) {
      const inspect = () => { if (worker.state === 'redundant' && !hasOfflinePractice()) failed(); };
      worker.addEventListener('statechange', inspect);
      inspect();
    }
    if (hasOfflinePractice()) updateOfflineStatus('可离线重开');
  }).catch(failed);
}
offlineService?.addEventListener('controllerchange', () => {
  if (hasOfflinePractice()) { preparingOffline = false; updateOfflineStatus('可离线重开'); }
});
if (hasOfflinePractice()) offlineStatus = '可离线重开';
window.addEventListener('online', () => { if (route?.practice) prepareOfflinePractice(); });
const previewText = '在升序数组里，目标比中间元素大时，只需查找右半边。';
let route = null;
let page = '';
let room = null;
let drafts = new Map();
let selected = null;
let connected = false;
let clockOrigin = 0;
let showSeats = false;
let typing = null;
let arenaView = null;
let arenaFrame = 0;
let clockTimer, clockDue = Infinity;
let cheerTimer;
let sound = deviceStore.getItem('night-sound') === 'on';
let inputMode = deviceStore.getItem('textdesk:input-mode');
if (!Object.hasOwn(inputModes, inputMode)) inputMode = 'system';
let Composer, composerModule;
let XiaoheKeys, keyModule, judgeXiaoheKeys;
let audioContext;
let seq = 0;

function toast(message, error = false) {
  const piece = document.createElement('div');
  piece.className = 'toast' + (error ? ' error' : '');
  piece.textContent = message;
  look('toasts').append(piece);
  setTimeout(() => piece.remove(), 3200);
}

function glyphStyle(index, position, mistake, skipped) {
  if (skipped?.has(index)) return 'skipped-char';
  return index < position ? 'done-char' : index === position
    ? 'next-char' + (mistake ? ' wrong-char' : '') : 'pending-char';
}

function highlight(text, position, mistake = false, skipped) {
  return chars(text).map((char, index) =>
    '<span class="' + glyphStyle(index, position, mistake, skipped) + '">' + encode(char) + '</span>').join('');
}

function display(element, value) {
  if (element && element.textContent !== value) element.textContent = value;
}

function markup(element, value) {
  if (element && element._view !== value) {
    element._view = value;
    element.innerHTML = value;
  }
}

async function api(path, { data, token, signal, method, timeoutMs = 8000 } = {}) {
  const headers = {};
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(path, {
    method: method ?? (data === undefined ? 'GET' : 'POST'), headers, redirect:'error',
    body: data === undefined ? undefined : JSON.stringify(data), signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-store'
  });
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    const error = new Error(info.error || '暂时无法连接会话。');
    error.status = response.status;
    throw error;
  }
  return response.json();
}

const roomApi = (code, endpoint = '') => '/api/rooms/' + code + endpoint;
const keyFor = (code) => 'night-pass:' + code;
const devicePass = 'textdesk:pass:';
const storedRoom = (slot) => tabStore.getItem(keyFor(slot)) ?? deviceStore.getItem(devicePass + slot);
function openStoredRoom(slot) {
  const token = storedRoom(slot);
  if (token) tabStore.setItem(keyFor(slot), token);
  go('/r/' + slot);
}
const visitKey = 'textdesk:visit:';
const nicknameKey = 'night-nickname';
const practiceResultKey = 'textdesk-practice-result';
const openPracticeKey = 'textdesk:open-practice';
const tabValue = (key) => { try { return JSON.parse(tabStore.getItem(key)); } catch { return null; } };
const practicePath = (level) => level === 'easy' ? '/practice' : '/practice?difficulty=' + level;
let storageWarning = false;
const loadDeviceSync = () => import('./browser-sync.js').catch(() => {});
if (deviceStore.getItem('textdesk:device-link')) loadDeviceSync();
window.addEventListener('storage', (event) => {
  if (event.key === 'textdesk:device-link' && event.newValue) loadDeviceSync();
});
function storageError() {
  if (!storageWarning) toast('本机存储暂时不可用。请检查可用空间，再打开「我的战绩」重试。', true);
  storageWarning = true;
}
function readPast(context, before) {
  return api(roomApi(context.code, '/history' + (before ? '?before=' + before : '')), { token: context.token, signal: context.controller.signal });
}
const rememberedNickname = (watch = false) => deviceStore.getItem(watch ? 'textdesk:watch-nickname' : nicknameKey) ?? '';

function rememberNickname(value, watch = false) {
  const name = chars(value.replace(/[\p{Cc}\p{Cf}]+/gu, '').trim()).slice(0, 16).join('');
  if (name) deviceStore.setItem(watch ? 'textdesk:watch-nickname' : nicknameKey, name);
}
const sequence = () => (seq = nextInputSequence(Math.max(seq,typing?.edit ?? 0), room?.typing, drafts.get(room?.self)));

function go(path) {
  if (location.pathname + location.search + location.hash !== path) history.pushState(null, '', path);
  navigate();
}

function resetPage() {
  stopClock();
  clearTimeout(cheerTimer);
  game.classList.remove('report-mode', 'typing-active', 'keyboard-up');
  page = '';
  room = null;
  drafts = new Map();
  selected = null;
  connected = false;
  showSeats = false;
  clearTimeout(typing?.draftTimer);
  typing = null;
  arenaView = null;
  cancelAnimationFrame(arenaFrame);
  arenaFrame = 0;
  foot.hidden = false;
}

async function navigate() {
  route?.practice?.pause();
  route?.controller.abort();
  resetPage();
  if (portal.open) portal.close();
  const code = roomPath.exec(location.pathname)?.[1].toLowerCase() ?? null;
  const watch = Boolean(code && new URLSearchParams(location.search).get('watch') === '1');
  const slot = code && roomSlot(code, watch);
  const context = { code, watch, slot, controller: new AbortController(),
    token: slot && (tabStore.getItem(keyFor(slot)) || (watch ? deviceStore.getItem(devicePass + slot) : null)) };
  route = context;
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (location.pathname === '/practice' || location.pathname === '/practice/') {
    prepareOfflinePractice();
    const params = new URLSearchParams(location.search);
    let id = params.get('run');
    const asResult = location.hash === '#result';
    if (id) {
      try { id = await savedRunId(id); } catch { /* Synchronous local drafts remain available. */ }
      if (route !== context) return;
    }
    const difficulty = difficultyOf(params.get('difficulty'));
    const recent = asResult && tabValue(practiceResultKey);
    const saved = recent && (id ? recent.round?.id === id : recent.difficulty === difficulty) ? recent : null;
    let draft;
    if (id && !saved) {
      const open = tabValue(openPracticeKey);
      draft = !asResult && (savedDraft(id) ?? (open?.id === id ? open : null));
      let row;
      if (draft && receiptId(id)) {
        // A second tab may have finished a previous copy of this draft.
        try { await recoverHistory(); [row] = await journal.rows([id]); } catch { /* This device can still resume its saved draft. */ }
        if (route !== context) return;
      }
      if (row || !draft) {
        if (receiptId(id)) history.replaceState(null, '', receiptPath(id));
        page = 'receipt';
        await showReceipt(app, id, context.controller.signal, row);
        return;
      }
    } else if (asResult && !saved) {
      history.replaceState(null, '', '/history');
      page = 'history'; showHistory(app, context.controller.signal);
      return;
    }
    if (!Practice) {
      showEntry('正在准备单练…', '正在读取练习题库。');
      try { await loadPractice(); }
      catch {
        if (route === context) showEntry('暂时无法读取题库', '恢复连接后可以重试。', '<button class="btn ghost" data-retry-practice>刷新页面</button>');
        return;
      }
      if (route !== context) return;
    }
    context.practice = new Practice({
      load() {
        const saved = deviceStore.getItem(practiceKey);
        try { return JSON.parse(saved); } catch { return null; }
      },
      save: (used) => deviceStore.setItem(practiceKey, JSON.stringify(used), true),
      savePractice, rotate:rotatePractice, onError:storageError, onSeparate:(practice) => {
        if (route !== context || practice !== context.practice) return;
        toast('另一窗口也在练这题，本窗口的进度已另存。');
        if (practice.phase === 'playing') applyState(practice.snapshot());
      }
    });
    const source = params.get('from');
    const validSource = Boolean(source && receiptId(source) === source);
    const historyLink = '<a class="btn ghost" href="/history" data-history>我的战绩</a>';
    if (!context.practice.restore(saved) && !context.practice.resume(draft)) {
      if (id) { page = 'receipt'; await showReceipt(app,id,context.controller.signal); return; }
      if (params.get('review') === '1') {
        if (source !== null && !validSource) { showEntry('原局编号无效', '请从我的战绩打开这局复练。', historyLink); return; }
        const char = params.has('char') ? params.get('char') : undefined;
        if (char !== undefined && !isReviewChar(char)) { showEntry('请选择一个待练字', '从错字本里选择要练的字或原句。', historyLink); return; }
        try {
          const rows = await readReviewRows(source, context.controller.signal, true);
          if (route !== context) return;
          const set = reviewSet(rows, difficulty, source);
          if (set.missing) { showEntry(reviewStatus(set), '可关联原设备或从备份导入这局战绩。', historyLink); return; }
          const items = set.source && params.get('again') === '1' ? set.original : set.pending;
          const plan = reviewPlan(items, source, char);
          if (!plan) {
            if (char !== undefined) {
              showEntry('「' + char + '」目前没有待练记录', '可以挑选其他待练字。', '<a class="btn ghost" data-history href="/history?book=1">打开错字本</a>');
              return;
            }
            const back = source ? '<a class="btn ghost" data-history href="' + encode(receiptPath(source)) + '">回看原局战绩</a>' : historyLink;
            const repeat = set.original?.length ? ' <a class="btn ghost" href="' + encode(reviewPath(set.source.difficulty, source, {again:true})) + '">重练一组原句</a>' : '';
            showEntry(reviewStatus(set), set.original?.length ? '这局的目标字都已在复练里打对。' : '有错字明细的战绩可以按原句复练。', back + repeat);
            return;
          }
          context.practice.start(plan.difficulty, plan.prompt);
        } catch {
          if (route === context) showEntry('暂时无法读取错字本', '可以从我的战绩重试。', historyLink);
          return;
        }
      } else await context.practice.start(difficulty);
    } else if (context.practice.prompt.reviewChars && !context.practice.prompt.reviewSource && validSource) {
      // Older drafts only kept their origin in the original tab's URL.
      const [original] = await journal.rows([source]).catch(() => []);
      if (route !== context) return;
      if (original?.difficulty === context.practice.difficulty &&
          context.practice.prompt.reviewChars.every((char) => original.mistakes?.some((m) => m.char === char))) {
        context.practice.prompt = {...context.practice.prompt, reviewSource:source};
      }
    }
    if (route !== context) return;
    connected = true;
    applyState(context.practice.snapshot());
  } else if (/^\/history\/?$/.test(location.pathname)) {
    const id = new URLSearchParams(location.search).get('record');
    if (id !== null) { page = 'receipt'; await showReceipt(app,id,context.controller.signal); return; }
    page = 'history';
    showHistory(app, context.controller.signal);
  } else if (!code) {
    showHome();
    if (location.hash === '#modes') requestAnimationFrame(() => look('modes')?.scrollIntoView());
  } else if (context.token) {
    context.outbox = new EditOutbox({
      signal: context.controller.signal,
      journal: roomEditJournal(browserEditStore(deviceStore), location.origin, (message) => toast(message,true)),
      send: (fields) => send('edit-batch', fields, context),
      retrying: () => toast('连接波动，已输入的字会自动补交。'),
      recovered: () => toast('待同步的输入已补交。'),
      resync: (message) => { toast(message); send('sync', {}, context).catch(() => context.attempt?.abort()); }
    });
    showEntry('正在进入会话…', '正在恢复你的参与状态。');
    context.record = roomRecorder(journal, (before) => readPast(context, before), storageError);
    connect(context);
  } else loadEntry(context);
}

function localRooms() {
  const links = [];
  for (const [store, prefix] of [[deviceStore, devicePass], [tabStore, 'night-pass:']]) {
    for (const key of store.keys()) if (key.startsWith(prefix)) links.push(location.origin + '/r/' + key.slice(prefix.length));
  }
  return recentRooms(links, (link) => {
    try { return JSON.parse(deviceStore.getItem(visitKey + link.slice((location.origin + '/r/').length))); } catch { return null; }
  }, location.origin + '/r/' + deviceStore.getItem('textdesk:last-room'));
}

function roomShortcut() {
  const rooms = localRooms();
  if (rooms.length > 1) return '<button type="button" class="nav-button" data-dialog="recent">最近房间 · ' + rooms.length + '</button>';
  if (!rooms.length) return '';
  const room = rooms[0];
  const slot = roomSlot(room.code, room.watch);
  return '<a href="/r/' + slot + '" data-recover-room="' + slot + '">' + (room.watch ? '继续查看' : '恢复上次会话') + ' · ' + encode(room.name) + '</a>';
}

const entryRequests = browserEntryRequests(tabStore, deviceStore, location.origin);
function entryButton(entry, style = 'ghost', time = false) {
  const actions = route.entryActions ??= [];
  let id = actions.indexOf(entry.key);
  if (id < 0) id = actions.push(entry.key) - 1;
  const label = entry.ownTab ? '重试' + entryLabel(entry) : entryLabel(entry,true);
  return '<button class="btn ' + style + '" data-retry-entry="' + id + '">' + encode(label) +
    (time ? ' · ' + encode(new Date(entry.at).toLocaleTimeString()) : '') + '</button>';
}

function pendingShortcut(code, watch) {
  const entries = entryRequests.list().filter((e) => !code || e.code === code && (!watch || e.data.watch));
  route.pendingEntries = entries;
  if (!entries.length) return '';
  if (entries.length === 1) return entryButton(entries[0]);
  return '<button class="btn ghost" data-list-entries>待确认的房间申请 · ' + entries.length + '</button>';
}

function refreshPending() {
  const area = look('pending-entries');
  if (!area) return;
  const focus = area.contains(document.activeElement) && document.activeElement.dataset.retryEntry;
  area.innerHTML = pendingShortcut(route.code, route.watch);
  if (focus) area.querySelector('[data-retry-entry="' + CSS.escape(focus) + '"]')?.focus({preventScroll:true});
}

async function receiveEntry(context, entry) {
  const {key, code, data} = entry;
  const result = confirmedEntry(await api(entryPath(code), {method:key ? 'PUT' : 'POST', signal:context.controller.signal,
    data:key ? {...data, attempt:key} : data}), code);
  const slot = roomSlot(result.code, data.watch);
  let savedTab = false, savedDevice = false;
  for (const [store, field] of [[tabStore,keyFor(slot)], [deviceStore,devicePass + slot]]) {
    try {
      store.setItem(field, result.token, true);
      if (store === tabStore) savedTab = true;
      else savedDevice = true;
    } catch { storageError(); }
  }
  if (key) entryRequests.confirmed(key, savedTab, savedDevice);
  deviceStore.setItem('textdesk:last-room', slot);
  rememberNickname(data.nickname, data.watch);
  if (route === context) go('/r/' + slot);
}

async function retrySavedEntry(context, index) {
  if (context.entryBusy) return;
  const entry = entryRequests.list().find((e) => e.key === context.entryActions?.[index]);
  if (!entry) {
    if (portal.open) portal.close();
    refreshPending(); toast('这次申请已在其他窗口处理。'); return;
  }
  context.entryBusy = true;
  dialogBody('正在找回房间身份', '<p>' + encode(entryLabel(entry)) + '</p>');
  try { await receiveEntry(context, entry); }
  catch (error) {
    if (route !== context) return;
    if (entryRejected(error.status)) {
      entryRequests.remove(entry.key);
      refreshPending();
      if (context.code && [409, 410].includes(error.status)) {
        portal.close();
        await loadEntry(context, entry.data.nickname, error.message);
      } else dialogBody('房间申请未通过', '<p>' + encode(error.message) + '</p><button class="btn ghost" data-close>返回</button>');
    } else {
      dialogBody('尚未收到确认', '<p>' + encode(error.status ? error.message : '检查网络后可以继续找回这次申请。') +
        '</p><div class="choice-row"><button class="btn primary" data-retry-entry="' + index + '">重试这次申请</button>' +
        '<button class="btn ghost" data-close>稍后处理</button><button class="btn ghost" data-forget-entry="' + index + '">放弃找回</button></div>');
    }
  } finally { context.entryBusy = false; }
}

window.addEventListener('storage', (event) => {
  if (event.key === null || event.key?.startsWith(entryPrefix)) refreshPending();
  if (page !== 'home' || !(event.key?.startsWith(devicePass) || event.key === 'textdesk:last-room' || event.key?.startsWith(visitKey))) return;
  const shortcut = look('recent-room-shortcut');
  if (shortcut) shortcut.innerHTML = roomShortcut();
  if (portal.open && portal.querySelector('.recent-rooms')) {
    const selected = document.activeElement?.dataset.recoverRoom;
    openDialog('recent');
    if (selected) portal.querySelector('[data-recover-room="' + CSS.escape(selected) + '"]')?.focus({preventScroll:true});
  }
});

function showHome() {
  page = 'home';
  app.innerHTML = `
    <section class="hero">
      <div class="screen-width hero-wrap">
        <div class="hero-copy">
          <div class="eyebrow">工作区 / 文本录入</div>
          <h1 class="hero-title">文本协作台</h1>
          <p class="hero-note">用双拼练习算法、网络和密码学，可以自己打，也可以和同伴接力。</p>
          <div class="hero-cta"><a class="btn primary" href="/practice" data-practice>单人练习</a><button class="btn ghost" data-dialog="create">新建会话</button><button class="btn ghost" data-dialog="join">加入会话</button></div>
          <p class="return-link"><button type="button" class="nav-button" data-install-terminal>安装终端命令</button></p>
          <div class="return-link" id="practice-shortcut" hidden>
            <a data-resume-one hidden></a>
            <details hidden><summary></summary><ul></ul></details>
          </div>
          <p class="return-link" id="recent-room-shortcut">${roomShortcut()}</p>
          <div id="pending-entries">${pendingShortcut()}</div>
        </div>
        <section class="demo-stage" aria-label="录入示例">
          <div class="demo-header"><strong>为什么二分查找要求数组有序？</strong><span class="example-label">示例</span></div>
          <div class="demo-body"><div class="demo-mode">源文本</div>
          <div class="demo-line" aria-label="${previewText}">${highlight(previewText, 7)}</div></div>
          <div class="demo-seats">
          ${[['成员 A', 64], ['成员 B', 28], ['成员 C', 12]].map(([name, percent]) =>
            `<div class="demo-seat"><header><span>${name}</span><span class="mono">${percent}%</span></header><div class="track"><i style="--progress:${percent}%"></i></div></div>`).join('')}
          </div>
        </section>
      </div>
    </section>
    <section class="screen-width modes" id="modes">
      <div class="section-head"><h2>录入方式</h2></div>
      <div class="mode-grid">
        ${Object.entries(modes).map(([id, mode]) => `<button class="mode-card" data-dialog="create" data-mode="${id}">
          <span class="mode-content"><h3>${mode.title}</h3><p>${mode.description}</p></span><span class="mode-go">使用此方式</span>
        </button>`).join('')}
      </div>
    </section>`;
  showPracticeShortcut(look('practice-shortcut'), route.controller.signal);
}

function showPracticeShortcut(slot, signal) {
  const single = slot.querySelector('a'), list = slot.querySelector('ul');
  const details = slot.querySelector('details'), summary = slot.querySelector('summary');
  function render(current) {
    const focused = document.activeElement;
    const hadFocus = slot.contains(focused);
    slot.hidden = !current.size;
    single.hidden = current.size !== 1;
    details.hidden = current.size < 2;
    if (details.hidden) details.open = false;
    if (current.size === 1) {
      const draft = current.values().next().value;
      single.href = runPath(difficultyOf(draft.difficulty), draft.id);
      display(single, '继续上次单练 · ' + draftLabel(draft));
    } else if (current.size > 1) display(summary, '待续单练 · ' + current.size + ' 局');
    if (details.open) {
      showDraftLinks(list, current);
    } else if (list.childElementCount) list.replaceChildren();
    if (hadFocus && (!focused.isConnected || focused.closest('[hidden]'))) {
      (current.size > 1 ? summary : current.size ? single : app.querySelector('[data-practice]')).focus({preventScroll:true});
    }
  }
  const refresh = watchDrafts(render, signal);
  details.addEventListener('toggle', refresh, {signal});
}

function dialogBody(title, inner) {
  portal.innerHTML = `<div class="portal-content"><div class="portal-head"><h2 id="portal-title">${title}</h2><button class="close" type="button" data-close aria-label="关闭">×</button></div>${inner}</div>`;
  if (!portal.open) portal.showModal();
  if (route?.practice?.pause()) applyState(route.practice.snapshot());
}

function openDialog(kind, mode = 'race', separately = false) {
  if (kind === 'practice') {
    if (!Practice) {
      dialogBody('单人练习', '<p id="practice-loading" class="quiet">正在读取练习题库…</p>');
      const loading = look('practice-loading');
      loadPractice().then(() => {
        if (portal.open && loading.isConnected) openDialog('practice');
      }).catch(() => {
        if (portal.open && loading.isConnected) dialogBody('暂时无法读取题库', '<button class="btn ghost" data-retry-practice>刷新页面</button>');
      });
      return;
    }
    dialogBody('单人练习 · 选择难度', '<div class="choice-row">' + Object.entries(difficultyNames).map(([key, label]) =>
      '<button type="button" class="btn ' + (key === 'easy' ? 'primary' : 'ghost') + '" data-practice-level="' + key + '">' + label + '</button>').join('') + '</div>');
  } else if (kind === 'recent') {
    const rooms = localRooms();
    dialogBody('最近房间', '<div class="recent-rooms">' + (rooms.map((room) =>
      '<a class="recent-room" href="' + invitePath(room) + '" data-recover-room="' + roomSlot(room.code, room.watch) + '"><strong>' + encode(room.name) +
      '</strong><span>' + encode(room.host) + ' · ' + room.code + (room.watch ? ' · 仅查看' : '') + '</span></a>').join('') || '<p>这台设备还没有可恢复的房间。</p>') + '</div>');
  } else if (kind === 'create') {
    const pending = route.pendingEntries?.filter((entry) => !entry.code) ?? [];
    if (pending.length && !separately) {
      dialogBody('上次开房还未收到确认', '<div class="form-set">' + pending.map((entry) => entryButton(entry,'primary',pending.length > 1)).join('') +
        '<button class="btn ghost" data-separate-room="' + encode(mode) + '">另外开一个房间</button></div>');
      return;
    }
    dialogBody('新建会话', `<form class="form-set" id="create-form">
      <label>显示名称<input class="field" name="nickname" autocomplete="nickname" maxlength="16" placeholder="例如，小周" value="${encode(rememberedNickname())}" required autofocus></label>
      <label>会话名称<input class="field" name="name" maxlength="24" placeholder="文本录入协作"></label>
      <div class="choice-row" role="group" aria-label="录入方式">${Object.entries(modes).map(([id, value]) =>
        `<button type="button" class="btn choice" aria-pressed="${id === mode}" data-choice="${id}">${value.title}</button>`).join('')}</div>
      <p class="form-error" role="alert"></p><button class="btn primary" type="submit">创建并进入</button></form>`);
  } else {
    dialogBody('加入会话', `<form class="form-set" id="find-form">
      <label>邀请链接或会话编号<input class="field" name="invite" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="粘贴会话邀请链接" required autofocus></label>
      <p class="form-error" role="alert"></p><button class="btn primary" type="submit">查找会话</button></form>`);
  }
}

function showEntry(title, text, extra = '') {
  page = 'entry';
  app.innerHTML = `<div class="screen-width room-shell"><section class="surface entry"><div class="eyebrow">文本协作台</div><h1>${encode(title)}</h1><p class="quiet">${encode(text)}</p>${extra}</section></div>`;
}

async function loadEntry(context, nickname = context.entryNickname, note = '') {
  context.entryNickname = nickname;
  context.invitation?.abort();
  const invitation = context.invitation = new AbortController();
  const signal = AbortSignal.any([context.controller.signal, invitation.signal]);
  showEntry('正在查找会话…', '正在读取会话与成员信息。');
  try {
    const entry = await api(roomApi(context.code), {signal});
    if (signal.aborted) return;
    const unavailable = seatUnavailable(entry);
    const savedViewer = storedRoom(roomSlot(context.code, true));
    const pending = pendingShortcut(context.code, context.watch);
    const roleEntries = context.pendingEntries.filter((item) => Boolean(item.data.watch) === context.watch);
    const prior = roleEntries.find((item) => item.ownTab);
    const suggestedName = nickname ?? prior?.data.nickname ?? rememberedNickname(context.watch);
    showEntry(entry.name, '', `
      <div id="pending-entries">${pending}</div>
      ${!context.watch && storedRoom(context.code) ? '<button class="btn primary" data-recover-room="' + context.code + '">恢复上次身份</button>' : ''}
      <form class="form-set" id="join-form">
        <label>显示名称 <span class="quiet">仅查看时可留空</span><input class="field" name="nickname" maxlength="16" autocomplete="nickname" placeholder="输入显示名称" value="${encode(suggestedName)}"></label>
        <p class="form-error" role="alert">${note === unavailable ? '' : encode(note)}</p>
        <div class="choice-row">${context.watch ? '' : '<button class="btn primary" type="submit" name="role" value="sit">参与录入</button>'}
        <button class="btn ghost" type="submit" name="role" value="watch">${savedViewer ? '继续查看' : '仅查看'}</button>
        ${context.watch ? '' : '<button class="btn ghost" type="button" data-recheck-seats>重新查看空位</button>'}</div>
        <p id="seat-notice" class="quiet" role="status"></p>
      </form>
      <p class="return-link"><button type="button" class="nav-button" data-terminal-invite>用终端${context.watch ? '观战' : '加入这间房'}</button></p>`);
    showInvitation(context, entry, signal);
  } catch (error) {
    if (signal.aborted || error.name === 'AbortError') return;
    const retry = error.status === 404 ? '<button class="btn" data-dialog="join">输入其他编号</button>' : '<button class="btn" data-retry-room>重新连接</button>';
    showEntry(error.status === 404 ? '未找到会话' : '暂时连不上', error.status ? error.message : '加入房间需要连到邀请地址，可以重试或先单独练习。',
      '<div class="button-row typing-row">' + retry + '<a class="btn ghost" href="/practice" data-practice>单人练习</a><a class="btn ghost" href="/" data-home>返回工作区</a></div>');
  }
}

function showInvitation(context, initial, signal) {
  const form = look('join-form'), summary = app.querySelector('.entry > p'), notice = look('seat-notice');
  const sit = form.querySelector('[value=sit]'), watch = form.querySelector('[value=watch]'), retry = form.querySelector('[data-recheck-seats]');
  let current = initial, worker;
  function paint(next) {
    const reason = seatUnavailable(next), opened = seatUnavailable(current) && !reason;
    current = next;
    context.entryRetry = next.entryRetry === true;
    context.entryGeneration = next.entryGeneration ?? 0;
    display(app.querySelector('.entry h1'), next.name);
    const pending = context.pendingEntries?.some((e) => Boolean(e.data.watch) === context.watch);
    const hint = pending ? '上次入房还未确认，可以先找回原身份。' : reason || (context.watch ? '将以查看者身份进入。' : '');
    display(summary, modes[next.mode].title + ' · ' + difficultyNames[difficultyOf(next.difficulty)] +
      ' · ' + next.occupied + ' / 8 位参与者' + (hint ? '。' + hint : ''));
    if (sit) {
      sit.hidden = Boolean(reason);
      sit.disabled = Boolean(reason || form.dataset.sending);
      retry.hidden = !reason;
      retry.disabled = Boolean(form.dataset.sending);
    }
    watch.className = 'btn ' + (sit && !reason ? 'ghost' : 'primary');
    display(notice, !sit ? '' : reason ? '空位变化会自动更新。' : opened ? '有空位了，可以参与录入。' : '');
    notice.hidden = !notice.textContent;
  }
  paint(initial);
  if (!sit) return;
  const read = (query, signal) => api(roomApi(context.code) + query, {signal, timeoutMs:query ? 28_000 : 8000});
  function offline() {
    display(notice, '正在重新连接以查看空位，已输入的昵称会保留。');
    notice.hidden = false;
    retry.hidden = false;
    retry.disabled = Boolean(form.dataset.sending);
  }
  async function follow(refresh = false) {
    worker?.abort();
    if (document.hidden || signal.aborted) return;
    worker = new AbortController();
    const active = AbortSignal.any([signal, worker.signal]);
    await watchAvailability(current, {read, update:paint, offline, signal:active, refresh});
  }
  context.refreshSeats = () => follow(true);
  document.addEventListener('visibilitychange', context.refreshSeats, {signal});
  follow();
}

function leaveRoom(context, removed = false) {
  if (route !== context) return;
  if (deviceStore.getItem(devicePass + context.slot) === context.token) {
    deviceStore.removeItem(devicePass + context.slot);
    deviceStore.removeItem(visitKey + context.slot);
    if (deviceStore.getItem('textdesk:last-room') === context.slot) deviceStore.removeItem('textdesk:last-room');
  }
  if (tabStore.getItem(keyFor(context.slot)) === context.token) tabStore.removeItem(keyFor(context.slot));
  navigate();
  if (removed) toast('你已被主持人移出房间，可通过原邀请链接重新加入。');
}

async function connect(context) {
  const endpoint = roomApi(context.code, '/events?v=2');
  let wait = 450;
  while (route === context && !context.controller.signal.aborted) {
    const attempt = context.attempt = new AbortController();
    let watchdog = setTimeout(() => attempt.abort(), 10000);
    try {
      const response = await fetch(endpoint, {
        headers: { Authorization: 'Bearer ' + context.token },
        signal: AbortSignal.any([attempt.signal, context.controller.signal]), cache: 'no-store'
      });
      if (route !== context || context.controller.signal.aborted) return;
      if (response.status === 401 || response.status === 404) {
        return leaveRoom(context);
      }
      if (!response.ok || !response.body) throw new Error('Room stream unavailable');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let chunk = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (route !== context) return;
        clearTimeout(watchdog);
        watchdog = setTimeout(() => attempt.abort(), 35000);
        chunk += decoder.decode(value, { stream: true });
        let edge;
        while ((edge = chunk.indexOf('\n\n')) !== -1) {
          const line = chunk.slice(0, edge);
          chunk = chunk.slice(edge + 2);
          if (!line.startsWith('data: ')) continue;
          const event = JSON.parse(line.slice(6));
          if (event.type === 'removed') return leaveRoom(context, true);
          if (!connected) {
            connected = true;
            if (room) toast('会话连接已恢复。');
            wait = 450;
          }
          handleEvent(event);
        }
      }
    } catch {
      if (context.controller.signal.aborted) return;
    } finally { clearTimeout(watchdog); attempt.abort(); }
    if (route !== context) return;
    context.outbox.pause();
    connected = false;
    drafts.clear();
    if (room) drawRoom();
    else showEntry('正在重新连接…', '连接恢复后将继续同步成员状态。', '<a class="btn ghost" href="/practice" data-practice>单人练习</a>');
    await new Promise((resolve) => setTimeout(resolve, wait));
    wait = Math.min(4500, wait * 1.8);
  }
}

function handleEvent(event) {
  if (event.type === 'state') {
    applyState(event.state);
  } else if (event.type === 'progress') {
    const round = room?.round;
    if (room?.phase !== 'playing' || round?.id !== event.round || event.revision <= room.revision ||
        (round.mode === 'relay' && round.active !== event.turn)) return;
    if (round.mode === 'race') round.records[event.id] = event.record;
    else round.turns[event.turn] = event.record;
    room.revision = event.revision;
    if (event.typing) { room.typing = event.typing; route.outbox?.update(room); }
    if (event.record.doneAt) {
      drafts.delete(event.id);
      paintDraft(event.id);
    }
    if (!arenaFrame) arenaFrame = requestAnimationFrame(() => {
      arenaFrame = 0;
      updateArena();
    });
  } else if (event.type === 'draft' && room?.phase === 'playing' && room.round?.id === event.round &&
      (room.round.mode === 'race' || room.round.active === event.turn)) {
    const previous = drafts.get(event.id);
    if (acceptsDraft(previous, event)) {
      drafts.set(event.id, event);
      paintDraft(event.id);
    }
  } else if (event.type === 'cheer' && look('cheer-log')) {
    display(look('cheer-log'), event.name + ' · ' + cheerNames[event.kind]);
    clearTimeout(cheerTimer);
    cheerTimer = setTimeout(() => display(look('cheer-log'), ''), 2700);
  }
}

async function send(type, fields = {}, context = route) {
  if (!context || route !== context) return;
  if (context.practice) {
    const practice = context.practice;
    if (type === 'edit-batch' && fields.round === room.round.id) practice.submit(fields.edits);
    else if (type === 'end-round' && fields.round === room.round.id) practice.finish();
    else if (type === 'rematch' && room.phase === 'results') {
      if (context.starting) return;
      context.starting = true;
      try { await practice.start(); } finally { context.starting = false; }
    }
    else if (type !== 'sync') return;
    if (practice.pendingResult) await practice.pendingResult;
    if (route !== context) return;
    applyState(practice.snapshot());
    return;
  }
  if (!context.token) return;
  const value = await api(roomApi(context.code, '/actions'), {
    data: { type, ...fields }, token: context.token, signal: context.controller.signal
  });
  if (route === context && value.state) applyState(value.state);
}

function action(type, fields) {
  send(type, fields).catch((error) => {
    if (error.name !== 'AbortError') toast(error.message, true);
  });
}

function applyState(state) {
  if (!route || state.code !== route.code || (room && state.revision < room.revision)) return;
  const previous = room;
  room = state;
  if (!state.practice) {
    route.outbox?.update(state);
    route.record?.(state);
    if (!previous && route.token) {
      if (!deviceStore.getItem(devicePass + route.slot)) deviceStore.setItem(devicePass + route.slot, route.token);
      deviceStore.setItem(visitKey + route.slot, JSON.stringify({name:state.name, at:Date.now()}));
      deviceStore.setItem('textdesk:last-room', route.slot);
    }
  }
  if (state.practice) {
    if (state.phase === 'results') tabStore.removeItem(openPracticeKey);
    else if (route.openRun !== state.round.id) {
      route.openRun = state.round.id;
      tabStore.setItem(openPracticeKey, JSON.stringify(route.practice.draftAt()));
    }
    const path = runPath(state.difficulty, state.round.id, Boolean(state.round.prompt.reviewChars), state.round.prompt.reviewSource) + (state.phase === 'results' ? '#result' : '');
    if (location.pathname + location.search + location.hash !== path) history.replaceState(null, '', path);
    acknowledgeRun(state.round.id, state.phase === 'results');
  }
  if (portal.open) {
    if (portal.querySelector('#room-receipt, #past-rounds') && playerTurnStarting(previous, state)) {
      portal.close();
      toast(state.phase === 'countdown' ? '即将开场，成绩已收起。' : '轮到你录入，成绩已收起。');
    } else {
      const confirmation = portal.querySelector('[data-confirm-end], [data-confirm-skip]')?.dataset;
      if (confirmation) {
        const sameRound = state.round?.id === (confirmation.confirmEnd ?? confirmation.round);
        const sameTurn = confirmation.confirmSkip === undefined || state.round?.active === Number(confirmation.confirmSkip);
        if (state.phase !== 'playing' || state.host !== state.self || !sameRound || !sameTurn) portal.close();
      }
    }
  }
  if (!state.practice && !previous && !rememberedNickname(route.watch)) {
    const name = state.members.find((member) => member.id === state.self)?.name;
    if (name && !['夜场玩家', '围观的朋友', '录入成员', '查看成员'].includes(name)) rememberNickname(name, route.watch);
  }
  clockOrigin = state.serverNow - performance.now();
  if (previous?.round?.id !== state.round?.id || previous?.round?.active !== state.round?.active ||
      state.phase === 'results') drafts.clear();
  for (const member of state.members) if (!member.online) drafts.delete(member.id);
  for (const id of Object.keys(state.round?.removed ?? {})) drafts.delete(id);
  if (previous?.phase === 'countdown' && state.phase === 'playing') beep(520);
  if (previous?.phase === 'playing' && state.phase === 'results') beep(660, .15);
  if (previous?.round?.id === state.round?.id && previous?.round?.active !== state.round?.active) beep(590);
  drawRoom();
}

function drawRoom() {
  if (!room) return;
  const nextPage = room.phase === 'lobby' ? 'lobby' : room.phase === 'results' ? 'results' : 'arena';
  if (page !== nextPage) {
    page = nextPage;
    if (page !== 'arena') {
      stopClock();
      clearTimeout(typing?.draftTimer);
      typing = null;
      arenaView = null;
    }
    game.classList.remove('report-mode', 'typing-active', 'keyboard-up');
    app.innerHTML = `<div class="screen-width room-shell${room.practice ? ' practice-shell' : ''}">
      <header class="room-head"><div class="room-ident"><span class="room-mark" aria-hidden="true">文</span><div><h1>${encode(room.name)}</h1><p class="room-sub"><span id="room-role" aria-live="polite"></span>${room.practice ? '<span id="offline-status"></span>' : ''}</p></div></div>
      <div class="button-row"><button class="btn small ghost" id="sound-button" data-sound></button>${room.practice
        ? '<button class="btn small ghost" data-install-terminal>安装终端</button><button class="btn small ghost" data-dialog="practice">更换难度</button><button class="btn small ghost" data-copy-terminal>终端练习命令</button><a class="btn small ghost" href="/" data-home>返回工作区</a>'
        : (route.watch && page !== 'lobby' && storedRoom(room.code) ? '<button class="btn small ghost" data-recover-room="' + room.code + '">恢复录入身份</button>' : '') +
          '<button class="btn small ghost" id="kick-button" data-kick-menu hidden>移出成员</button><button class="btn small ghost" data-room-history>房间往期</button><button class="btn small ghost" data-copy>' + (route.watch ? '复制观战链接' : '复制邀请链接') + '</button><button class="btn small ghost" data-terminal-invite>终端加入命令</button>'}</div></header>
      <p class="connection" id="connection" role="status" hidden></p><div id="room-view"></div></div>`;
    if (page === 'arena') mountArena();
    if (page === 'results') window.scrollTo({ top: 0, behavior: 'instant' });
  }
  const user = room.members.find((m) => m.id === room.self);
  const who = roomRoleLabel(room,user,connected);
  const difficulty = difficultyNames[difficultyOf(room.difficulty)];
  if (room.practice) updateOfflineStatus(offlineStatus);
  display(look('room-role'), room.practice ? difficulty + (storageWarning ? ' · 本机存储不可用' : room.typing?.edit || room.round.startAt !== null ? ' · 单人练习' : ' · 第一次输入后开始计时') : who + ' · ' + modes[room.mode].title + ' · ' + difficulty);
  const notice = look('connection');
  notice.hidden = connected && !room.storagePending;
  if (!notice.hidden) display(notice, connected ? '房间进度正在等待存盘，服务会自动重试。' : '连接中断，正在重连。');
  if (!room.practice) updateKickControls();
  updateSoundLabel();
  if (page === 'lobby') drawLobby(user);
  if (page === 'arena') updateArena();
  if (page === 'results') {
    if (room.practice) drawPracticeResults();
    else drawResults();
  }
}

function updateKickControls() {
  const members = room.kickMembers ?? [];
  const button = look('kick-button');
  button.hidden = !members.length;
  button.disabled = !connected;
  if (!portal.open) return;
  const list = portal.querySelector('[data-kick-list]');
  const confirmation = portal.querySelector('[data-confirm-kick]');
  if (!list && !confirmation) return;
  if (!connected || !members.length || (confirmation && !members.some((m) => m.id === confirmation.dataset.confirmKick))) {
    portal.close();
  } else if (list) {
    markup(list, members.map((member) => '<button class="btn ghost" data-kick-member="' +
      encode(member.id) + '">' + encode(memberChoiceLabel(member, members)) + '</button>').join(''));
  }
}

function drawLobby(user) {
  const seated = room.members.filter((m) => m.seat !== null);
  const watchers = room.members.filter((m) => m.seat === null && m.online);
  const host = room.host === room.self;
  const ready = allReady(seated);
  const userSeated = user?.seat != null;
  const disabled = connected ? '' : 'disabled';
  const open = seated.length < 8;
  const mainActions = [];
  if (host && ready) mainActions.push('<button class="btn primary" data-act="start" ' + disabled + '>开始录入</button>');
  if (userSeated) {
    if (!(host && ready)) mainActions.push(`<button class="btn primary" data-ready="${!user.ready}" ${disabled}>${user.ready ? '取消就绪' : '标记就绪'}</button>`);
    if (host && ready) mainActions.push(`<button class="btn ghost" data-ready="false" ${disabled}>取消就绪</button>`);
    mainActions.push(`<button class="btn ghost" data-act="watch" ${disabled}>切换为仅查看</button>`);
  } else if (route.watch && (open || storedRoom(room.code))) {
    mainActions.push('<button class="btn primary" data-recover-room="' + room.code + '">' + (storedRoom(room.code) ? '恢复录入身份' : '加入录入') + '</button>');
  } else if (open) {
    mainActions.push(`<button class="btn primary" data-seat="${Array.from({ length: 8 }, (_, i) => i).find((seat) => !seated.some((m) => m.seat === seat))}" ${disabled}>加入录入</button>`);
  }
  if (host && seated.some((m) => !m.online && m.id !== room.self)) {
    mainActions.push(`<button class="btn ghost" data-act="release-offline" ${disabled}>移除离线成员</button>`);
  }
  if (host && !userSeated && !ready) mainActions.push('<button class="btn ghost" data-act="start" disabled>开始录入</button>');
  markup(look('room-view'), `
    <div class="lobby-layout">
      <section class="surface"><div class="surface-head"><h2>协作成员</h2><span class="mono">${seated.length} / 8</span></div>
        <div class="lobby-floor"><div class="table-plaque"><b>${encode(room.name)}</b><code class="mono">${room.code.toUpperCase()}</code></div>
        <div class="seat-grid">${Array.from({ length: 8 }, (_, seat) => {
          const m = seated.find((entry) => entry.seat === seat);
          const number = String(seat + 1).padStart(2, '0');
          return m ? `<div class="seat-tile ${m.id === room.self ? 'me' : ''} ${m.online && m.ready ? 'ready' : ''}">
            <div class="seat-top"><span class="mono">${number}</span><i class="led ${m.online ? m.ready ? 'on' : 'hot' : ''}"></i></div>
            <strong>${encode(m.name)}</strong><small>${m.id === room.host ? '主持人 · ' : ''}${m.online ? m.ready ? '已就绪' : '待就绪' : '已离线'}</small></div>` :
            `<button class="seat-tile empty" data-seat="${seat}" ${disabled}><span class="seat-top mono">${number}</span><strong>可加入</strong><small>${userSeated ? '切换位置' : '参与录入'}</small></button>`;
        }).join('')}</div></div>
        <div class="watchers"><b>查看成员 · ${watchers.length} 人</b>${watchers.length ? watchers.map((item) => encode(item.name)).join('、') : '暂无查看成员'}</div>
      </section>
      <section class="surface lobby-controls"><div class="surface-head"><h2>会话设置</h2><span class="mono">${host ? '主持人可调整' : '由主持人设置'}</span></div><div class="lobby-ops">
        ${Object.entries(modes).map(([id, mode]) => `<button class="mode-option" data-room-mode="${id}" aria-pressed="${room.mode === id}" ${host ? disabled : 'disabled'}><b>${mode.title}</b><small>${mode.description}</small></button>`).join('')}
        <div class="choice-row" role="group" aria-label="录入难度">${Object.entries(difficultyNames).map(([id, label]) =>
          `<button type="button" class="btn small choice" data-room-difficulty="${id}" aria-pressed="${difficultyOf(room.difficulty) === id}" ${host ? disabled : 'disabled'}>${label}</button>`).join('')}</div>
        ${room.inputRule === undefined ? '' : '<div class="choice-row" role="group" aria-label="录入规则">' +
          Object.entries(inputRuleNames).map(([id,label]) =>
            `<button type="button" class="btn small choice" data-room-input-rule="${id}" aria-pressed="${inputRuleOf(room.inputRule) === id}" ${host ? disabled : 'disabled'}>${label}</button>`).join('') + '</div>'}
        <div class="lobby-cta">${mainActions.join('')}<p>${seated.length < 2 ? '至少需要两位录入成员。可以复制邀请链接。'
          : ready ? '成员已就绪，等待主持人开始。' : '录入成员全部在线且就绪后即可开始。'}</p></div>
      </div></section>
    </div>`);
}

function sourceCredits(entries) {
  const links = entries.map(({title, url}) => '<a href="' + url + '" target="_blank" rel="noopener">' + encode(title) + '</a>');
  return '<p>' + readingCredit + ' · <a href="' + readingLicense + '" target="_blank" rel="noopener">CC BY-SA 4.0</a></p><p>' +
    links.join('、') + '</p>';
}

function sourcePanel(prompt, turn, practice = false) {
  const entries = readingSources(prompt);
  if (!entries.length) return '';
  if (practice) return '<button class="btn small ghost" data-practice-sources aria-haspopup="dialog">本题来源</button>';
  const current = Number.isInteger(turn) && entries[Math.floor(turn / 4)];
  return '<details class="material-credit"><summary>本题来源' + (current ? ' · ' + encode(current.title) : '') +
    '</summary>' + sourceCredits(entries) + '</details>';
}

async function showReadingHint() {
  if (!room?.practice || room.phase !== 'playing') return;
  const {text, skipEnglish} = room.round.prompt, at = room.typing.position;
  dialogBody('当前字怎么打 · 练习已暂停', '<div id="reading-help" aria-live="polite">正在读取本地词音…</div>' +
    '<button class="btn primary" data-resume-practice autofocus>继续练习</button>');
  const panel = look('reading-help');
  try {
    const { readingHint } = await import('./reading-hint.js');
    if (!panel.isConnected || !portal.open) return;
    const hint = readingHint(text, at, skipEnglish);
    markup(panel, '<p><b>' + encode(hint.title) + '</b></p>' + hint.lines.map((line) => '<p>' + encode(line) + '</p>').join(''));
  } catch {
    display(panel, '暂时无法读取本地词音，可以关闭后重试。');
  }
}

function mountArena() {
  look('room-view').innerHTML = `
    <div class="arena-top"><div class="arena-state"><i class="led on"></i><span id="arena-state" aria-live="polite"></span></div>
    <div class="button-row"><button class="btn small ghost" id="pause-practice" data-pause-practice aria-haspopup="dialog" hidden>暂停练习</button><button class="btn small ghost end-round" id="end-round" data-end-round aria-haspopup="dialog" hidden>结束录入</button><button class="btn small ghost seats-toggle" data-seats aria-controls="arena-board" aria-expanded="false">成员进度</button><span class="mono time" id="race-time">00:00</span></div></div>
    <div class="arena-layout">
      <section class="surface typing-stage" aria-label="文本录入区">
        <div class="typing-core"><div class="round-label"><span id="round-label"></span><div class="round-tools">
          <span id="turn-timer" class="mono"></span><span id="arena-input-rule" hidden>小鹤键位</span><select id="input-mode" aria-label="输入方式" hidden>${Object.entries(inputModes).map(([id, label]) =>
            '<option value="' + id + '">' + label + '</option>').join('')}</select><button type="button" data-focus-typing id="focus-typing" class="btn small ghost" hidden>开始输入</button>
        </div></div>
          <div class="turn-context" id="previous-turn"></div>
          <div class="typing-surface" id="typing-surface" role="group" aria-label="录入当前正文" aria-describedby="typing-help">
            <div class="target" id="target"></div>
            <textarea class="ime-anchor" id="type-input" rows="1" wrap="off" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-label="录入当前正文" aria-describedby="typing-help" hidden disabled></textarea>
          </div>
          <div class="turn-context done" id="next-turn"></div>
          <p id="typing-help" class="typing-help"></p>
        </div>
        <div class="stage-foot"><span id="stage-foot"></span>${room.practice ? '<button class="btn small ghost" data-reading-hint aria-haspopup="dialog">当前字怎么打</button>' : ''}<div class="reactions" id="reactions" aria-label="进度反馈">${Object.entries(cheerNames).map(([key, name]) =>
          `<button class="btn ghost small" data-cheer="${key}">${name}</button>`).join('')}</div><button class="btn small ghost" id="skip-button" data-skip hidden>跳过当前段</button></div>
        <div class="countdown" id="countdown" hidden><div><p>即将开始录入</p><span class="mono" id="countdown-number">3 秒</span></div></div>
      </section>
      <aside id="arena-board" class="surface arena-board mobile-closed"><div class="surface-head"><h2 id="board-title"></h2><span id="board-size" class="mono"></span></div><div class="board" id="players"></div></aside>
    </div>
    <div class="typing-overlay" id="typing-overlay" hidden>
      <span class="draft-readout" id="current-draft" aria-label="组字" hidden></span>
      <div class="input-candidates" id="input-candidates" aria-label="组字候选" hidden></div>
    </div>
    <div id="prompt-sources"></div>
    <p id="cheer-log" class="cheer-log" role="status"></p>
    <details id="relay-history" class="surface relay-history" hidden>
      <summary id="relay-history-title"></summary><ol id="relay-history-lines"></ol>
    </details>`;
  const space = document.createElement('span');
  space.className = 'composition-space';
  space.setAttribute('aria-hidden', 'true');
  arenaView = { cards: new Map(), chars: [], position: 0, text: '', id: null, space };
  bindInput();
  look('input-mode').value = inputMode;
  const mode = arenaInputMode();
  if (mode !== 'system' && !composerClass(mode)) prepareComposer(mode);
}

function updateArena() {
  if (page !== 'arena' || !room?.round || !look('target')) return;
  const { round } = room;
  const skipEnglish = round.prompt.skipEnglish === true;
  const isRace = round.mode === 'race';
  const own = round.roster.includes(room.self);
  const stage = room.phase === 'playing';
  const players = round.roster.map((id) => roundMember(room, id)).filter(Boolean);
  const person = (id) => players.find((p) => p.id === id);
  const activeTurn = round.turns?.[round.active];
  const watching = !own;
  if (isRace && (!selected || !round.roster.includes(selected))) selected = own ? room.self : round.roster[0];
  if (isRace && own) selected = room.self;
  const id = isRace ? selected : activeTurn.player;
  const isMe = id === room.self;
  const record = isRace ? round.records[id] : activeTurn;
  const eligible = stage && isMe && !record.doneAt;
  const target = isRace ? round.prompt.text : round.prompt.lines[round.active];
  const key = eligible && connected ? round.id + ':' + (isRace ? 'race' : round.active) : null;
  syncTyping(key, target);
  const position = typing?.key === key ? typing.position : record.position;
  const mistake = typing?.mistake ?? false;
  arenaView.id = id;
  const personName = person(id)?.name || '成员';

  const waitingInput = room.practice && round.startAt === null && (room.typing?.edit || round.elapsedMs);
  let heading;
  if (room.practice) heading = waitingInput ? '输入后继续计时' : '本地练习';
  else if (!stage) heading = '会话准备中';
  else if (!isRace) heading = isMe ? '请录入当前段' : '当前处理人 · ' + personName;
  else if (watching) heading = '仅查看 · ' + personName;
  else heading = record.doneAt != null ? submittedRaceStatus(room) : '并行录入 · 进行中';
  display(look('arena-state'), heading);
  display(look('round-label'), isRace ? round.prompt.title : '第 ' + (round.active + 1) + ' 段 · ' + personName);
  const sourceKey = round.id + '/' + (isRace ? '' : Math.floor(round.active / 4));
  if (arenaView.sourceKey !== sourceKey) {
    markup(look('prompt-sources'), sourcePanel(round.prompt, isRace ? undefined : round.active, room.practice));
    arenaView.sourceKey = sourceKey;
  }
  const previous = round.turns?.[round.active - 1];
  display(look('previous-turn'), previous ? (previous.status === 'skipped' ? '上一段已跳过　' : '上一段已完成　') + round.prompt.lines[round.active - 1] : '');
  look('previous-turn').hidden = !previous;
  const history = look('relay-history');
  const prior = round.turns?.slice(0, round.active) ?? [];
  history.hidden = !prior.length;
  display(look('relay-history-title'), '分段记录 · ' + prior.filter((turn) => turn.status === 'done').length + ' 段已完成');
  markup(look('relay-history-lines'), prior.map((turn, i) => `<li><span class="${turn.status === 'skipped' ? 'missed' : 'mint'}">${turn.status === 'skipped' ? '跳过' : '完成'}</span> ${encode(round.prompt.lines[i])}</li>`).join(''));
  const next = nextRelayTurn(round);
  display(look('next-turn'), next ? '下一位　' + person(next.player)?.name : '');
  look('next-turn').hidden = !next;
  const field = look('type-input');
  const playable = Boolean(key);
  const keyed = arenaInputMode() === xiaoheKeyMode;
  look('input-mode').hidden = !playable || keyed;
  look('arena-input-rule').hidden = !keyed;
  if (!playable && typingFocused()) document.activeElement.blur();
  field.hidden = !playable;
  field.disabled = !playable;
  look('typing-surface').dataset.playable = String(playable);
  syncTypingControls();
  paintLine(target, position, mistake);
  paintDraft(id);
  paintCandidates();
  arenaView.help = !stage ? '' : eligible ? connected ? '也可以点正文直接输入。' : '正在恢复你的输入进度。'
    : isRace ? own ? '已提交，可继续查看成员进度。' : '选择成员可查看对应录入。' : '';
  paintTypingHelp();
  display(look('stage-foot'), isRace ? raceProgress(target, position, skipEnglish) :
    (round.active + 1) + ' / ' + round.turns.length + ' 段 · ' + round.prompt.title);
  look('skip-button').hidden = isRace || !stage || room.host !== room.self;
  look('skip-button').disabled = !connected;
  const end = look('end-round');
  look('pause-practice').hidden = !room.practice || !stage;
  end.hidden = !stage || room.host !== room.self;
  if (room.practice) display(end, '结束练习');
  end.disabled = !connected;
  look('reactions').hidden = !stage || room.practice;
  look('countdown').hidden = stage;
  focusNewTurn();
  if (room.practice) {
    updateClock();
    return;
  }
  display(look('board-title'), isRace ? '进度明细' : '成员分工');
  display(look('board-size'), players.length + ' 位成员');
  look('arena-board').classList.toggle('mobile-closed', !showSeats);
  const toggle = game.querySelector('[data-seats]');
  toggle.setAttribute('aria-expanded', String(showSeats));
  display(toggle, showSeats ? '收起明细' : '成员进度');

  const order = isRace ? [...players].sort((a, b) => {
    const one = round.records[a.id], two = round.records[b.id];
    return (one.order ?? Infinity) - (two.order ?? Infinity) || two.position - one.position || a.seat - b.seat;
  }) : players;
  const board = look('players');
  if (board.dataset.mode !== round.mode) board.dataset.mode = round.mode;
  const relayDone = new Map();
  for (const turn of round.turns ?? []) {
    if (turn.status === 'done') relayDone.set(turn.player, (relayDone.get(turn.player) ?? 0) + 1);
  }
  order.forEach((player, index) => {
    const score = round.records?.[player.id];
    const total = isRace ? progressCount(target, Infinity, skipEnglish) : 2;
    const done = isRace ? progressCount(target, player.id === room.self && typing ? typing.position : score.position, skipEnglish) :
      relayDone.get(player.id) ?? 0;
    const active = !isRace && player.id === id;
    const selectedCard = isRace && player.id === selected;
    const label = isRace ? raceMemberStatus(room,player,done) : relayMemberStatus(round,player,done);
    let card = arenaView.cards.get(player.id);
    if (!card) {
      const element = document.createElement(isRace && watching ? 'button' : 'div');
      element.dataset.player = player.id;
      if (element.tagName === 'BUTTON') element.dataset.follow = player.id;
      element.innerHTML = '<span class="player-top"><span class="seat-num"></span><strong></strong><span class="player-count mono"></span></span>' +
        '<span class="rank-status"></span><span class="track"><i></i></span><span class="draft draft-chip"></span>';
      const parts = [...element.querySelectorAll('.seat-num,strong,.player-count,.rank-status,.track i,.draft')];
      card = { element, rank: parts[0], name: parts[1], count: parts[2], status: parts[3], track: parts[4], draft: parts[5] };
      arenaView.cards.set(player.id, card);
    }
    const style = ['player-card', selectedCard && 'selected', active && 'active-turn', score?.doneAt && 'finished'].filter(Boolean).join(' ');
    if (card.element.className !== style) card.element.className = style;
    if (watching && isRace && card.element.getAttribute('aria-pressed') !== String(selectedCard)) {
      card.element.setAttribute('aria-pressed', String(selectedCard));
    }
    display(card.rank, String((isRace ? index : player.seat) + 1).padStart(2, '0'));
    display(card.name, player.name);
    card.statusLabel = label;
    card.composable = stage && player.online && (isRace ? score.doneAt == null : active);
    paintCardProgress(card, done, total);
    paintCardDraft(card, player.id);
    if (board.children[index] !== card.element) {
      const focused = document.activeElement === card.element;
      if (card.element.parentNode === board && board.moveBefore) board.moveBefore(card.element, board.children[index] ?? null);
      else board.insertBefore(card.element, board.children[index] ?? null);
      if (focused && document.activeElement !== card.element) card.element.focus({ preventScroll: true });
    }
  });
  updateClock();
}

function paintCardProgress(card, done, total) {
  if (!card || card.count.textContent === done + '/' + total) return;
  display(card.count, done + '/' + total);
  card.track.style.setProperty('--progress', Math.round(done / total * 100) + '%');
}

function raceProgress(text, position, skipEnglish) {
  return progressCount(text, position, skipEnglish) + ' / ' + progressCount(text, Infinity, skipEnglish) + ' 字符';
}

function paintLine(text, position, mistake) {
  const target = look('target');
  const skipEnglish = room.round.prompt.skipEnglish === true;
  const changed = arenaView.text !== text || arenaView.skipEnglish !== skipEnglish;
  if (changed) {
    arenaView.glyphs = chars(text);
    arenaView.skipEnglish = skipEnglish;
    arenaView.skipped = skipEnglish ? skippedTypingPositions(arenaView.glyphs) : undefined;
  }
  const {skipped} = arenaView;
  position = nextRequiredPosition(arenaView.glyphs, position, skipped);
  if (changed) {
    arenaView.text = text;
    target.classList.toggle('long-target', arenaView.glyphs.length > 120);
    target.setAttribute('aria-label', text);
    target.innerHTML = highlight(text, position, mistake, skipped);
    arenaView.chars = [...target.children];
    target.scrollTop = 0;
  } else if (arenaView.position !== position || arenaView.mistake !== mistake) {
    const start = Math.min(arenaView.position, position);
    const end = Math.min(arenaView.chars.length - 1, Math.max(arenaView.position, position));
    for (let i = start; i <= end; i++) {
      arenaView.chars[i].className = glyphStyle(i, position, mistake, skipped);
    }
  }
  const moved = changed || arenaView.position !== position;
  arenaView.position = position;
  arenaView.mistake = mistake;
  if (moved) {
    const glyph = arenaView.chars[position];
    if (glyph) glyph.append(arenaView.space);
    else arenaView.space.remove();
    placeCaret(true);
  }
}

function arenaInputMode() {
  return room?.round?.inputRule === xiaoheKeyMode ? xiaoheKeyMode : inputMode;
}

function composerClass(mode) {
  return mode === xiaoheKeyMode ? XiaoheKeys : Composer;
}

function usingSystemInput() {
  return arenaInputMode() === 'system' || typing?.composing || Boolean(typing?.ending);
}

function visibleDraft(id) {
  return id === room.self && usingSystemInput() ? '' : drafts.get(id)?.text ?? '';
}

function paintCardDraft(card, id) {
  if (!card) return;
  const draft = card.composable ? visibleDraft(id) : '';
  display(card.draft, draft);
  display(card.status, draft ? '组字中' : card.statusLabel);
}

function paintDraft(id) {
  if (!arenaView) return;
  paintCardDraft(arenaView.cards.get(id), id);
  if (id !== arenaView.id) return;
  const value = visibleDraft(id);
  const readout = look('current-draft');
  if (readout.textContent === value) return;
  const reveal = Boolean(value && (readout.hidden || typing && id === room.self));
  display(readout, value);
  readout.hidden = !value;
  look('typing-surface').dataset.draft = String(Boolean(value));
  placeCaret(reveal);
}

function paintTypingHelp() {
  const element = look('typing-help');
  if (!element) return;
  const input = look('type-input');
  const own = typing && arenaView.id === room.self && !input.disabled;
  const focused = typingFocused();
  const hasFocused = own && arenaView.focusedKey === typing.key;
  const resume = look('focus-typing');
  resume.hidden = !own || focused;
  display(resume, hasFocused ? '继续输入' : '开始输入');
  const mistake = own && typing.mistake;
  let note = arenaView.help ?? '';
  const mode = arenaInputMode();
  if (own && mode !== 'system') note = !composerClass(mode) ? '正在准备本地词库…' :
    (mistake ? '重输当前字。' : '') + (capturesKeyboard() ? '' : '系统输入法切到英文。') +
    (mode === xiaoheKeyMode ? '两键匹配后自动过字。' : '空格或 1–5 选字，-/= 翻页。');
  else if (mistake) note = '直接重输当前字。';
  else if (own && focused) note = '直接输入，候选词照常选择。';
  else if (hasFocused) note = '已保留进度，点正文也能继续。';
  if (own && !mistake && arenaView.skipped?.size) note += ' 英文会自动跳过。';
  display(element, note);
  element.classList.toggle('problem', Boolean(mistake));
}

function setNativeValue(input, value) {
  if (input.value === value) return;
  input.value = value;
  if (document.activeElement === input) input.setSelectionRange(value.length, value.length);
}

function syncTyping(key, target) {
  const input = look('type-input');
  const authority = route.outbox?.position ?? room.typing;
  if (typing?.key !== key) {
    clearTimeout(typing?.draftTimer);
    const mode = arenaInputMode();
    const Input = composerClass(mode);
    typing = key ? { key, target, round: room.round.id, turn: room.round.mode === 'relay' ? room.round.active : null,
      composer: mode !== 'system' && Input ? new Input(mode) : null } : null;
    if (!typing) { setNativeValue(input, ''); return; }
  }
  if (!typing || !authority || typing.composing || typing.ending ||
      typing.edit === authority.edit && typing.position === authority.position &&
      typing.mistake === Boolean(authority.mistake || authority.wrong)) return;
  const { edit, position, mistake, wrong } = authority;
  if (typing.composer?.mode === xiaoheKeyMode && position !== typing.position) cancelComposer();
  Object.assign(typing, { edit, position, mistake: Boolean(mistake || wrong), prefix: chars(target).slice(0, position).join('') });
  setNativeValue(input, typing.prefix);
}

function pushDraft(current, text, seq = sequence(), submit = false) {
  if (!connected || typing !== current) return;
  if (text) beginPracticeInput();
  const { round, turn } = current;
  const event = { type: 'draft', round, turn, seq, id: room.self, text };
  handleEvent(event);
  clearTimeout(current.draftTimer);
  const transmit = () => {
    if (typing !== current || !connected) return;
    current.lastDraftAt = performance.now();
    send('draft', { round, turn, seq, text }).catch(() => {});
  };
  if (submit) return;
  const wait = 32 - (performance.now() - (current.lastDraftAt ?? -Infinity));
  if (!text || wait <= 0) transmit();
  else current.draftTimer = setTimeout(transmit, wait);
}

function capturesKeyboard() {
  return arenaInputMode() !== 'system' && !touchInput.matches;
}

function typingFocused() {
  const id = document.activeElement?.id;
  return id === 'type-input' || id === 'typing-surface';
}

function syncTypingControls() {
  const input = look('type-input');
  if (!input) return;
  const surface = look('typing-surface');
  const capture = !input.disabled && capturesKeyboard();
  input.tabIndex = capture ? -1 : 0;
  if (capture) surface.tabIndex = 0;
  else surface.removeAttribute('tabindex');
}

function selectInputMode(mode) {
  inputMode = mode;
  deviceStore.setItem('textdesk:input-mode', mode);
  const selector = look('input-mode');
  if (selector) selector.value = mode;
  syncTypingControls();
}

function focusTyping() {
  const input = look('type-input');
  if (!input || input.disabled) return;
  syncTypingControls();
  // Focusing a non-editable element lets the browser deliver physical keys directly.
  const receiver = capturesKeyboard() ? look('typing-surface') : input;
  if (document.activeElement !== receiver) receiver.focus({ preventScroll: true });
}

function beginPracticeInput() {
  if (route?.practice?.beginInput()) applyState(route.practice.snapshot());
}

async function prepareComposer(mode) {
  try {
    if (mode === xiaoheKeyMode) {
      keyModule ??= import('./xiaohe-keys.js');
      ({XiaoheKeys, judgeXiaoheKeys} = await keyModule);
    } else {
      composerModule ??= import('./composer.js');
      Composer = (await composerModule).Composer;
    }
    if (arenaInputMode() === mode && typing && typing.composer?.mode !== mode) {
      const current = typing, input = look('type-input');
      const Input = composerClass(mode);
      current.composer = new Input(mode);
      const pending = current.pendingKeys ?? [];
      delete current.pendingKeys;
      for (const key of pending) {
        if (typing !== current) break;
        if (!composerKey(input, key) && key.length === 1) {
          setNativeValue(input, current.prefix + key);
          commitInput(input);
        }
      }
    }
  } catch {
    if (mode === xiaoheKeyMode) {
      keyModule = null;
      if (arenaInputMode() === mode) toast('未能读取小鹤词库，请刷新后继续。', true);
    } else {
      composerModule = null;
      if (arenaInputMode() === mode) {
        const focused = typingFocused();
        selectInputMode('system');
        if (focused) focusTyping();
        toast('未能读取本地词库，已切回系统输入法。', true);
      }
    }
  }
  if (page === 'arena') { paintDraft(room.self); paintCandidates(); paintTypingHelp(); }
}

function paintCandidates() {
  const panel = look('input-candidates');
  if (!panel) return;
  const composer = typing?.composer;
  panel.hidden = usingSystemInput() || composer?.mode === xiaoheKeyMode || !composer?.code;
  if (!panel.hidden) markup(panel, composer.choices.map((word, index) =>
    '<button type="button" class="btn small choice" data-candidate="' + index + '"><small>' + (index + 1) + '</small> ' + encode(word) + '</button>').join('') +
    (!composer.choices.length ? '<span>暂无候选，可继续输入或退格。</span>' : '') +
    (composer.pages > 1 ? '<button type="button" data-candidate-page="-" aria-label="上一页候选"' +
      (composer.page ? '' : ' disabled') + '>‹</button><span>' + (composer.page + 1) + ' / ' + composer.pages +
      '</span><button type="button" data-candidate-page="=" aria-label="下一页候选"' +
      (composer.page + 1 < composer.pages ? '' : ' disabled') + '>›</button>' : ''));
  placeCaret();
}

function composerKey(input, key) {
  const current = typing, composer = current?.composer;
  const mode = arenaInputMode();
  if (!current || mode === 'system') return false;
  if (!composer) {
    const printable = mode === xiaoheKeyMode ? chars(key).length === 1 : /^[a-zü]$/i.test(key);
    if (!printable && !(current.pendingKeys?.length &&
        (/^[' 1-5=-]$/.test(key) || ['Backspace','Escape','Enter','PageUp','PageDown'].includes(key)))) return false;
    (current.pendingKeys ??= []).push(key);
    beginPracticeInput();
    return true;
  }
  const before = composer.draft;
  const commit = composer.key(key, current.target, current.position, room.round.prompt.skipEnglish === true);
  if (commit === null) return false;
  if (commit) {
    setNativeValue(input, current.prefix + commit);
    commitInput(input, true);
  }
  if (typing === current && before !== composer.draft && (!commit || composer.code)) pushDraft(current, composer.draft);
  paintCandidates();
  return true;
}

function cancelComposer() {
  if (typing) delete typing.pendingKeys;
  if (!typing?.composer?.code) return;
  typing.composer.reset();
  pushDraft(typing, '');
  paintCandidates();
}

function focusNewTurn() {
  // Touch keyboards may require a tap, so leave the manual start control available.
  if (!typing || arenaView.focusedKey === typing.key || touchInput.matches ||
      portal.open || document.visibilityState !== 'visible' || !document.hasFocus()) return;
  const active = document.activeElement;
  if (active !== document.body && !app.contains(active)) return;
  focusTyping();
}

function bindInput() {
  const input = look('type-input');
  const target = look('target');
  const surface = look('typing-surface');
  const selector = look('input-mode'), panel = look('input-candidates');
  selector.addEventListener('change', () => {
    // Native menus can leave focus on the body when a choice is committed.
    const active = document.activeElement;
    const resume = typingFocused() || active === selector || active === document.body;
    cancelComposer();
    if (typing) typing.composer = null;
    selectInputMode(selector.value);
    paintDraft(room.self);
    paintCandidates();
    if (selector.isConnected && resume) focusTyping();
    paintTypingHelp();
    if (inputMode !== 'system') prepareComposer(inputMode);
  });
  panel.addEventListener('pointerdown', (event) => { if (event.button === 0) event.preventDefault(); });
  panel.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    focusTyping();
    composerKey(input, button.dataset.candidatePage ?? String(Number(button.dataset.candidate) + 1));
  });
  surface.addEventListener('keydown', (event) => {
    if (!typing || usingSystemInput() || event.isComposing || event.keyCode === 229 ||
        event.ctrlKey || event.metaKey || event.altKey) return;
    if (composerKey(input, event.key)) {
      event.preventDefault();
    } else if (event.target === surface && chars(event.key).length === 1) {
      event.preventDefault();
      setNativeValue(input, typing.prefix + event.key);
      commitInput(input);
    }
  });
  const isPromptHit = (event) => event.target === target || arenaView.chars.includes(event.target);
  target.addEventListener('mousedown', (event) => {
    if (isPromptHit(event) && typingFocused()) event.preventDefault();
  });
  target.addEventListener('click', (event) => {
    if (isPromptHit(event) && !event.defaultPrevented) focusTyping();
  });
  target.addEventListener('scroll', () => placeCaret());
  target.addEventListener('drop', (event) => {
    if (isPromptHit(event)) event.preventDefault();
  });
  input.addEventListener('compositionstart', () => {
    if (!typing) return;
    placeCaret(true);
    beginPracticeInput();
    cancelComposer();
    if (typing.ending) finishComposition(input, typing);
    typing.composing = true;
    paintDraft(room.self);
  });
  input.addEventListener('compositionupdate', (event) => {
    if (!typing) return;
    typing.composing = true;
    pushDraft(typing, event.data || '');
  });
  input.addEventListener('compositionend', (event) => {
    const current = typing;
    if (!current) return;
    current.composing = false;
    current.ending = { canceled: event.data === '' };
    setTimeout(() => finishComposition(input, current), 0);
  });
  input.addEventListener('input', (event) => {
    if (!typing || document.activeElement !== input || event.isComposing || typing.composing || typing.ending) return;
    const mode = arenaInputMode();
    if (mode !== 'system' && event.inputType === 'insertText' && event.data &&
        (mode === xiaoheKeyMode || /^[a-zü'1-5 =-]+$/i.test(event.data))) {
      setNativeValue(input, typing.prefix);
      for (const key of chars(event.data)) {
        if (composerKey(input, key)) continue;
        if (!typing) break;
        setNativeValue(input, typing.prefix + key);
        commitInput(input);
      }
      return;
    }
    commitInput(input, event.inputType === 'insertCompositionText' || event.inputType === 'insertFromComposition');
  });
  input.addEventListener('beforeinput', (event) => {
    if (['insertFromPaste', 'insertFromPasteAsQuotation', 'insertFromDrop', 'insertLineBreak', 'insertParagraph'].includes(event.inputType)) {
      event.preventDefault();
      return;
    }
    if (!typing || typing.composing || typing.ending || event.isComposing) return;
    if (event.cancelable && event.inputType === 'deleteContentBackward' && composerKey(input, 'Backspace')) {
      event.preventDefault();
      return;
    }
    if (event.cancelable && event.inputType === 'insertText' && event.data?.length === 1 && composerKey(input, event.data)) {
      event.preventDefault();
      return;
    }
    const boundary = typing.prefix.length;
    if (input.selectionStart < boundary) input.setSelectionRange(boundary, Math.max(boundary, input.selectionEnd));
    if (event.inputType.startsWith('delete') && input.selectionStart === boundary && input.selectionEnd === boundary) {
      event.preventDefault();
    }
  });
  for (const event of ['paste', 'drop']) {
    input.addEventListener(event, (e) => { e.preventDefault(); toast('此录入区仅接受键盘输入。'); });
  }
  for (const editor of [input, surface]) {
    editor.addEventListener('focus', () => {
      if (editor === input) input.setSelectionRange(input.value.length, input.value.length);
      if (typing) arenaView.focusedKey = typing.key;
      game.classList.add('typing-active');
      paintTypingHelp();
      keepInputVisible();
    });
    editor.addEventListener('blur', (event) => {
      game.classList.remove('typing-active', 'keyboard-up');
      if (!room?.practice && !panel.contains(event.relatedTarget)) cancelComposer();
      const current = typing;
      if (current?.composing || current?.ending) {
        // Leaving the field can make an IME finalize its unselected draft.
        current.composing = false;
        current.ending = null;
        setNativeValue(input, current.prefix);
        pushDraft(current, '');
      }
      paintTypingHelp();
      placeCaret();
    });
  }
}

function finishComposition(input, current) {
  if (typing !== current || !current.ending) return;
  const { canceled } = current.ending;
  current.ending = null;
  if (canceled || document.activeElement !== input) {
    setNativeValue(input, current.prefix);
    pushDraft(current, '');
  } else commitInput(input, true);
}

function keyBuffer(current, value, skipEnglish) {
  const {prefix, target, position} = current;
  const suffix = value.startsWith(prefix) ? value.slice(prefix.length) : prefix.startsWith(value) ? '' : value;
  const text = chars(suffix.replace(/[\p{Cc}\p{Cf}]/gu, '')).slice(0, maxCommitLength).join('');
  const judged = judgeXiaoheKeys(target, position, text, undefined, skipEnglish);
  const accepted = judged.accepted ? chars(target).slice(0, judged.position).join('') : prefix;
  return {...judged, text, prefix:accepted, value:accepted};
}

function commitInput(input, composed = false) {
  const current = typing;
  if (!current || !connected) return;
  const base = current.position;
  const skipEnglish = room.round.prompt.skipEnglish === true;
  const keyed = arenaInputMode() === xiaoheKeyMode;
  if (keyed && !judgeXiaoheKeys) {
    setNativeValue(input, current.prefix);
    return;
  }
  const result = keyed ? keyBuffer(current, input.value, skipEnglish) :
    judgeBuffer(current.target, base, current.prefix, input.value, composed, skipEnglish);
  setNativeValue(input, result.value);
  if (!result.text) {
    if (composed) pushDraft(current, '');
    return;
  }
  current.position = result.position;
  current.mistake = result.mistake;
  current.prefix = result.prefix;
  const seq = sequence();
  current.edit = Math.max(seq, current.edit + 1);
  const edit = { edit: current.edit, base, text: result.text, seq };
  if (!room.practice) route.outbox.add(edit, result.position, result.mistake, result.errors);
  paintLine(current.target, current.position, current.mistake);
  pushDraft(current, '', seq, true);
  paintTypingHelp();
  if (room.round.mode === 'race') {
    paintCardProgress(arenaView.cards.get(room.self), progressCount(current.target, current.position, skipEnglish),
      progressCount(current.target, Infinity, skipEnglish));
    display(look('stage-foot'), raceProgress(current.target, current.position, skipEnglish));
  }
  if (room.practice) action('edit-batch', { round: current.round, turn: current.turn, retry: true, edits: [edit] });
}

function placeCaret(keepVisible = false) {
  const target = look('target');
  if (!target) return;
  const glyph = arenaView?.chars[arenaView.position];
  const surface = look('typing-surface');
  const overlay = look('typing-overlay');
  if (!glyph) {
    surface.dataset.cursor = 'end';
    overlay.hidden = true;
    return;
  }
  surface.dataset.cursor = 'active';
  const input = look('type-input');
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? document.documentElement.clientWidth;
  const height = viewport?.height ?? document.documentElement.clientHeight;
  let box = target.getBoundingClientRect();
  let rect = glyph.getBoundingClientRect();
  let end = Math.max(rect.bottom, arenaView.space.getBoundingClientRect().bottom);
  if (keepVisible && target.scrollHeight > target.clientHeight) {
    const rowBottom = Math.min(end, rect.top + target.clientHeight);
    const scroll = rect.top < box.top ? rect.top - box.top - 4 : Math.max(0, rowBottom - box.bottom);
    if (scroll) {
      target.scrollTop += scroll;
      rect = glyph.getBoundingClientRect();
      end = Math.max(rect.bottom, arenaView.space.getBoundingClientRect().bottom);
    }
  }
  if (keepVisible && typingFocused()) {
    const rowTop = rect.top - 4;
    const rowBottom = Math.min(end + 4, rowTop + height);
    const scroll = rowTop < top ? rowTop - top : Math.max(0, rowBottom - top - height);
    if (scroll) {
      window.scrollBy({ top:scroll, behavior:'instant' });
      box = target.getBoundingClientRect();
      rect = glyph.getBoundingClientRect();
      end = Math.max(rect.bottom, arenaView.space.getBoundingClientRect().bottom);
    }
  }
  if (!input.hidden) {
    // Leave space for the Pinyin readout above the system candidate window.
    const x = Math.max(0, Math.min(rect.left - box.left, target.clientWidth - input.offsetWidth));
    const y = Math.max(0, Math.min(rect.bottom + 24 - box.top, target.clientHeight - input.offsetHeight));
    input.style.left = x + 'px';
    input.style.top = y + 'px';
  }
  placeDraft(overlay, rect, {
    left: Math.max(box.left, left + 6),
    right: Math.min(box.left + target.clientWidth, left + width - 6),
    top: Math.max(box.top, top),
    bottom: Math.min(end, box.bottom, top + height) - 4
  });
}

function placeDraft(overlay, glyph, {left, right, top, bottom}) {
  const readout = look('current-draft');
  const y = glyph.bottom + 5;
  overlay.hidden = (readout.hidden && look('input-candidates').hidden) ||
    glyph.bottom <= top || glyph.right <= left || glyph.left >= right || y + 12 > bottom;
  if (overlay.hidden) return;

  overlay.style.maxWidth = Math.min(420, right - left) + 'px';
  overlay.style.maxHeight = bottom - y + 'px';
  const x = Math.max(left, Math.min(glyph.left, right - overlay.offsetWidth));
  overlay.style.left = x + 'px';
  overlay.style.top = y + 'px';
  if (!readout.hidden) {
    const padding = 5;
    const offset = Math.max(0, Math.min(glyph.left - x - padding, overlay.clientWidth - readout.offsetWidth - 2 * padding));
    readout.style.left = offset + 'px';
  }
}

function keepInputVisible() {
  const input = look('type-input');
  const focused = input && document.activeElement === input;
  const viewport = window.visualViewport;
  const active = focused && narrow.matches && viewport &&
    (window.innerHeight - viewport.height > 100 || viewport.height < 520);
  game.classList.toggle('keyboard-up', Boolean(active));
  placeCaret(true);
}
window.visualViewport?.addEventListener('resize', keepInputVisible);
window.visualViewport?.addEventListener('scroll', () => placeCaret(), { passive: true });
window.addEventListener('resize', keepInputVisible);
window.addEventListener('scroll', () => placeCaret(), { passive: true });
window.addEventListener('focus', focusNewTurn);
document.addEventListener('visibilitychange', focusNewTurn);
portal.addEventListener('close', () => {
  if (!portal.open && room?.practice && room.phase === 'playing' && portal.querySelector('[data-resume-practice]')) focusTyping();
  else focusNewTurn();
});
window.addEventListener('blur', () => {
  if (typingFocused()) document.activeElement.blur();
});

function stopClock() {
  clearTimeout(clockTimer);
  clockDue = Infinity;
}

function updateClock() {
  if (page !== 'arena' || !room?.round || document.hidden) { stopClock(); return; }
  const now = performance.now() + clockOrigin;
  const round = room.round;
  display(look('race-time'), arenaClock(room, now));
  if (room.phase === 'countdown') {
    const value = Math.max(1, Math.ceil((room.round.startAt - now) / 1000));
    display(look('countdown-number'), value + ' 秒');
  }
  const turn = room.round.turns?.[room.round.active];
  display(look('turn-timer'), turn?.startAt ? clock(now - turn.startAt) : '');
  if (round.startAt === null) { stopClock(); return; }
  // The two displayed clocks may cross a second boundary at different instants.
  const nextTick = (start) => 1000 - ((now - start) % 1000 + 1000) % 1000;
  const mainClock = room.phase === 'playing' && !room.practice ? round.endAt ?? round.startAt : round.startAt;
  const wait = Math.min(nextTick(mainClock), turn?.startAt != null ? nextTick(turn.startAt) : Infinity) + 2;
  const due = performance.now() + wait;
  if (due < clockDue - 1) {
    clearTimeout(clockTimer);
    clockDue = due;
    clockTimer = setTimeout(function tickClock() { clockDue = Infinity; updateClock(); }, wait);
  }
}

function myResultActions(state) {
  const row = personalRecord(state);
  if (!row) return '';
  return '<button class="btn ghost" data-room-receipt>我的本局战绩</button>' + (row.mistakes?.length ?
    '<a class="btn ghost" href="' + encode(runPath(row.difficulty, null, true, row.id)) + '">复练本局错字</a>' : '');
}

function drawPracticeResults() {
  const { prompt, result } = room.round;
  const row = personalRecord(room);
  markup(look('room-view'), `
    <button class="btn small ghost report-exit" data-report="off">退出简洁视图</button>
    <section class="surface results-stage">
      <div class="eyebrow">练习记录</div>
      <h2>${encode(prompt.title)}</h2>
      ${sourcePanel(prompt)}
      <p class="stage-results-meta">${difficultyNames[difficultyOf(room.difficulty)]} · ${result.full ? '已完成' : '未完成'} · 正确 ${result.count} / ${result.total} 字</p>
      ${result.comment ? '<p class="practice-comment">' + encode(result.comment) + '</p>' : ''}
      ${result.mistakes?.length ? '<p class="practice-misses">易错字　' + encode(mistakeLabel(result.mistakes)) + '</p>' : ''}
      ${prompt.reviewChars && result.full ? '<p>本轮练清 ' + prompt.reviewChars.filter((c) => !result.mistakes?.some((m) => m.char === c)).length + ' / ' + prompt.reviewChars.length + ' 个目标字</p>' : ''}
      <dl class="practice-stats">
        <div><dt>用时</dt><dd class="mono">${clock(result.ms, true)}</dd></div>
        <div><dt>正确字/分</dt><dd class="mono">${rateLabel(result)}</dd></div>
        <div><dt>差错</dt><dd class="mono">${result.errors}</dd></div>
      </dl>
      ${prompt.reviewChars || result.mistakes?.length ? '<div id="practice-review-actions" aria-live="polite"></div>' : ''}
      <div class="result-actions"><button class="btn primary" data-act="rematch">换一篇材料</button><button class="btn ghost" data-copy-receipt="${encode(row.id)}">复制本局链接</button><a class="btn ghost" data-history href="${encode(groupPath(row))}">查看本档表现</a><button class="btn ghost" data-report="on">简洁视图</button></div>
    </section>`);
  showReviewActions(look('practice-review-actions'), row, route.controller.signal);
}

function updateNextRound() {
  const next = nextRoundReady(room);
  const vote = look('next-vote'), start = look('next-start'), lobby = look('next-lobby'), reopen = look('next-reopen');
  const note = look('next-round-status');
  const message = reopenLobbyHint(room) || next?.status || '';
  note.hidden = !message;
  display(note, message);
  vote.hidden = !next?.canVote;
  if (next?.canVote) {
    display(vote, next.label);
    vote.dataset.nextReady = String(!next.signed);
    vote.setAttribute('aria-pressed',String(next.signed));
    vote.className = 'btn ' + (next.signed ? 'ghost' : 'primary');
  }
  start.hidden = !next?.canStart;
  lobby.hidden = room.host !== room.self;
  display(lobby, next ? '返回大厅' : '新建录入批次');
  reopen.hidden = room.host === room.self || !room.reopenLobby;
  vote.disabled = start.disabled = lobby.disabled = !connected;
  reopen.disabled = !connected || room.reopenLobby !== 'open';
}

function drawResults() {
  const { round, name } = room;
  const view = look('room-view');
  const key = round.id + '/' + room.self;
  if (view.dataset.result === key) { updateNextRound(); return; }
  const { ranking, awards, ms } = compatibleResult(round);
  const relay = round.mode === 'relay';
  const complete = ranking.filter((row) => row.full).length;
  markup(view, `
    <button class="btn small ghost report-exit" data-report="off">退出简洁视图</button>
    <div class="awards-screen">
      <section class="surface results-stage">
        <div class="eyebrow">录入记录</div><h2>${encode(name)}</h2>
        ${sourcePanel(round.prompt)}
        <p class="stage-results-meta">${modes[round.mode].title} · ${difficultyNames[difficultyOf(round.difficulty)]} · ${complete} / ${ranking.length} 已提交 · 总用时 <span class="mono">${clock(ms, true)}</span>${round.finishReason === 'host' ? ' · 已由主持人结束' : round.finishReason === 'timeout' ? ' · 已到时结束' : ''}</p>
        ${relay ? '<p class="quiet">' + relayRankNote + '</p>' : ''}
        <p class="quiet" id="next-round-status" role="status" hidden></p>
        <div class="result-actions">
          <button class="btn primary" id="next-start" data-act="start-next" data-round="${encode(round.id)}" hidden>开始下一局</button>
          <button class="btn primary" id="next-vote" data-next-ready data-round="${encode(round.id)}" hidden>准备下一局</button>
          <button class="btn ghost" id="next-lobby" data-act="rematch" data-round="${encode(round.id)}" hidden>返回大厅</button>
          <button class="btn primary" id="next-reopen" data-reopen-lobby="${encode(round.id)}" hidden>重开原房大厅</button>
          ${myResultActions(room)}<button class="btn ghost" data-report="on">简洁视图</button></div>
      </section>
      <section class="surface"><div class="surface-head"><h2>提交明细</h2><span class="mono">${ranking.length} 位成员</span></div>
        <div class="result-list"><div class="result-row"><span class="row-meta">成员</span><span class="row-meta">${relay ? '本人接棒用时' : '用时'}</span><span class="row-meta">正确字/分</span><span class="row-meta">差错</span></div>
          ${ranking.map((row) => {
            const timing = playerTiming(row);
            return `<div class="result-row">
            <span class="name"><span class="mono">${row.place ? String(row.place).padStart(2, '0') : '—'}</span>${encode(resultMemberLabel(row, ranking, room.self))}${row.full ? '' : ' <small class="quiet">' + resultLabel(row) + ' · 正确 ' + timing.count + '/' + row.total + ' 字</small>'}${row.mainAward ?
              '<span class="main-award" title="' + encode(row.mainAward.reason) + '">' + encode(row.mainAward.label) + '</span>' : ''}</span>
            <span class="mono">${timing.ms ? clock(timing.ms, true) : '—'}</span><span class="mono">${rateLabel(timing)}</span><span class="mono">${row.errors}</span>
            ${row.comment ? '<p class="row-comment">' + encode(row.comment) + '</p>' : ''}
          </div>${row.turns ? '<div class="result-turns">' + row.turns.map((turn) => `<span class="${turn.status === 'skipped' ? 'skipped' : ''}">第 ${turn.index + 1} 段　${turnLabel(turn)}${turn.ms === null ? '' : ' ' + clock(turn.ms, true)}${turn.status === 'done' ? ' · ' + turn.value.toFixed(1) + ' 字/分' : ''}</span>`).join('') + '</div>' : ''}`;
          }).join('')}
        </div></section>
      ${awards.length ? `<section class="surface"><div class="surface-head"><h2>处理摘要</h2></div><dl class="record-notes">
        ${awards.map((award) => `<div><dt>${encode(award.label ?? (relay && award.kind === 'lightning' ? '录入速率最高' : recordLabels[award.kind]))}</dt><dd>${encode(resultMemberLabel(award, ranking, room.self))}</dd>${award.label && award.reason ? '<dd class="award-reason">' + encode(award.reason) + '</dd>' : ''}</div>`).join('')}
      </dl></section>` : ''}
    </div>`);
  view.dataset.result = key;
  updateNextRound();
}

function updateSoundLabel() {
  const button = look('sound-button');
  if (button) {
    display(button, sound ? '提示音开' : '提示音关');
    button.setAttribute('aria-pressed', String(sound));
  }
}

function enableAudio() {
  if (!sound || !globalThis.AudioContext) return Promise.resolve();
  audioContext ??= new AudioContext();
  return audioContext.resume().catch(() => {});
}

function beep(frequency, duration = .09) {
  if (!sound || !audioContext || audioContext.state !== 'running') return;
  const now = audioContext.currentTime;
  const tone = audioContext.createOscillator();
  const volume = audioContext.createGain();
  tone.type = 'sine';
  tone.frequency.value = frequency;
  volume.gain.setValueAtTime(.0001, now);
  volume.gain.exponentialRampToValueAtTime(.115, now + .012);
  volume.gain.exponentialRampToValueAtTime(.0001, now + duration);
  tone.connect(volume).connect(audioContext.destination);
  tone.start(now);
  tone.stop(now + duration);
}

async function writeClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch { return false; }
  }
  // Ordinary LAN HTTP pages can still handle the copy event during a click.
  let supplied = false;
  const supply = (event) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    supplied = true;
  };
  document.addEventListener('copy', supply, true);
  try { return document.execCommand('copy') && supplied; }
  catch { return false; }
  finally { document.removeEventListener('copy', supply, true); }
}

function copyFeedback(message) {
  if (!portal.open) return toast(message);
  let status = look('copy-status');
  if (!status) {
    status = document.createElement('p');
    status.id = 'copy-status';
    status.className = 'quiet return-link';
    status.setAttribute('role','status');
    portal.querySelector('.portal-content').append(status);
  }
  display(status,message);
}

async function copyText(text, label, message) {
  if (await writeClipboard(text)) return copyFeedback(message);
  dialogBody(label, `<label class="form-set">复制下方内容<input class="field" id="copy-field" readonly value="${encode(text)}"></label>`);
  const field = look('copy-field');
  field.focus();
  field.select();
  copyFeedback('已选中全部内容，可以按系统复制快捷键，或长按复制。');
}

async function copyCommand(field) {
  const value = field.value;
  const copied = await writeClipboard(value);
  if (!field.isConnected || !portal.open || field.value !== value) return;
  if (!copied) {
    field.focus();
    field.select();
  }
  copyFeedback(copied ? '命令已复制。' : '已选中整条命令，可以按系统复制快捷键，或长按复制。');
}

function copyInvite() {
  return copyText(location.origin + invitePath(route), route.watch ? '观战邀请' : '会话邀请', '邀请链接已复制。');
}

function showTerminalInvite() {
  const commands = terminalInviteCommands({origin:location.origin, code:route.code, watch:route.watch});
  if (!commands) {
    dialogBody('用终端加入', '<p>运行 <code>textdesk</code>，在「加入房间」粘贴这个地址。</p>' +
      '<input class="field" readonly aria-label="邀请链接" value="' + encode(location.origin + invitePath(route)) + '">');
    return;
  }
  dialogBody(route.watch ? '用终端观战' : '用终端加入这间房', '<div class="form-set">' +
    '<label>使用环境<select class="field" id="invite-platform">' +
    '<option value="posix">首次使用 · macOS / Linux</option><option value="windows">首次使用 · Windows</option>' +
    '<option value="installed">已安装 textdesk</option></select></label>' +
    '<label>在终端运行<textarea class="field terminal-command" id="invite-command" rows="4" readonly spellcheck="false"></textarea></label>' +
    '<button class="btn primary" type="button" data-copy-command="invite-command">复制命令</button>' +
    '<p class="quiet" id="invite-help"></p></div>');
  const platform = look('invite-platform');
  const update = () => {
    look('copy-status')?.remove();
    look('invite-command').value = commands[platform.value];
    display(look('invite-help'), platform.value === 'installed' ? '也可以打开 textdesk，在「加入房间」粘贴邀请链接。' :
      '需要 Node.js 22 或更新版本。这条命令会安装 textdesk 并打开房间。以后输入 textdesk 即可使用。');
  };
  platform.value = /^win/i.test(navigator.userAgentData?.platform ?? navigator.platform) ? 'windows' : 'posix';
  platform.addEventListener('change', update);
  update();
}

function showTerminalInstall() {
  const command = terminalInstallCommand(location.origin);
  if (!command) {
    dialogBody('安装终端命令', '<p>请通过服务的 IP 或域名打开本页，获取对应的安装命令。</p>');
    return;
  }
  dialogBody('安装终端命令', '<p>使用 Node.js 22 或更新版本，在终端运行一次。</p>' +
    '<label class="form-set">安装命令<input class="field" id="install-command" readonly value="' + encode(command) + '"></label>' +
    '<button type="button" class="btn small ghost" data-copy-command="install-command">复制安装命令</button>' +
    '<p>安装后在任意目录输入 <code>textdesk</code>，就能单人练习、开房，或粘贴朋友的房间地址。</p>');
}

game.addEventListener('click', (event) => {
  if (event.defaultPrevented || !(event.target instanceof Element)) return;
  const control = event.target.closest('button, a');
  if (!control || (control.tagName === 'A' && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey))) return;
  const data = control.dataset;
  if ('roomHistory' in data && route?.token) {
    const context = route, self = room?.self;
    showRoomHistory(dialogBody, async (before) => recoverPastPage(await readPast(context,before),self,journal,storageError),self);
  }
  if ('roomReceipt' in data && room?.phase === 'results') {
    const row = personalRecord(room);
    if (row) showRoomReceipt(dialogBody, row, route.controller.signal);
  }
  if ('retryPractice' in data) location.reload();
  if ('retryRoom' in data && route?.code) loadEntry(route);
  if ('separateRoom' in data) openDialog('create', data.separateRoom, true);
  if ('listEntries' in data) dialogBody('待确认的房间申请', '<div class="form-set">' + route.pendingEntries.map((entry) =>
    entryButton(entry,'ghost',true)).join('') + '</div>');
  if ('retryEntry' in data) retrySavedEntry(route, Number(data.retryEntry));
  if ('forgetEntry' in data) dialogBody('放弃找回这次申请？', '<p>之后无法用这次申请恢复房间身份。</p><div class="choice-row">' +
    '<button class="btn primary" data-close>保留申请</button><button class="btn ghost" data-confirm-forget="' + Number(data.forgetEntry) + '">确认放弃</button></div>');
  if ('confirmForget' in data) {
    const key = route.entryActions?.[Number(data.confirmForget)];
    if (key) entryRequests.remove(key);
    portal.close(); refreshPending();
  }
  if ('recheckSeats' in data) route?.refreshSeats?.();
  if ('history' in data) { event.preventDefault(); go('/history' + (control.search || '')); }
  if (data.recoverRoom) {
    event.preventDefault();
    openStoredRoom(data.recoverRoom);
  }
  if ('home' in data) { event.preventDefault(); go('/'); }
  if ('practice' in data) {
    event.preventDefault();
    openDialog('practice');
  }
  if (data.practiceLevel) {
    go(practicePath(data.practiceLevel));
    focusTyping();
  }
  if ('modes' in data) { event.preventDefault(); go('/#modes'); }
  if ('top' in data) { event.preventDefault(); window.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' }); }
  if ('focusTyping' in data) focusTyping();
  if (data.dialog) openDialog(data.dialog, data.mode);
  if ('kickMenu' in data && connected && room?.kickMembers?.length) {
    dialogBody('选择要移出的成员', '<div class="form-set" data-kick-list></div>');
    updateKickControls();
  }
  if (data.kickMember && connected) {
    const members = room?.kickMembers ?? [];
    const member = members.find((entry) => entry.id === data.kickMember);
    if (member) {
      dialogBody('确认移出成员？', `<p class="quiet">将 <strong>${encode(memberChoiceLabel(member, members))}</strong> 移出房间。对方可以用原邀请链接重新加入。</p>
        <div class="button-row"><button class="btn ghost" data-close autofocus>取消</button><button class="btn primary" data-confirm-kick="${encode(member.id)}">确认移出</button></div>`);
    }
  }
  if (data.confirmKick) {
    portal.close();
    action('kick', {memberId:data.confirmKick});
  }
  if ('close' in data) portal.close();
  if ('resumePractice' in data && room?.practice) { portal.close(); focusTyping(); }
  if ('readingHint' in data) showReadingHint();
  if ('practiceSources' in data && room?.practice && room.phase === 'playing') {
    dialogBody('本题来源 · 练习已暂停', '<div class="material-credit">' + sourceCredits(readingSources(room.round.prompt)) +
      '</div><button class="btn primary" data-resume-practice autofocus>继续练习</button>');
  }
  if ('pausePractice' in data && room?.practice && room.phase === 'playing') {
    dialogBody('练习已暂停', '<p>已打的字会保留，下次输入时继续计时。</p>' +
      '<div class="button-row"><button class="btn primary" data-resume-practice autofocus>继续练习</button>' +
      '<button class="btn ghost" data-send-practice hidden>发到我的设备</button>' +
      '<a class="btn ghost" href="/history#devices" data-pair-practice hidden>关联设备续练</a></div><p data-send-note role="status"></p>');
    if (route.practice.record.edit) {
      const send = portal.querySelector('[data-send-practice]'), pair = portal.querySelector('[data-pair-practice]');
      loadDeviceSync().then((sync) => { if (sync && send.isConnected) (sync.isPaired() ? send : pair).hidden = false; });
    }
  }
  if ('sendPractice' in data && route?.practice) {
    const id = route.practice.id, note = portal.querySelector('[data-send-note]');
    control.disabled = true; note.textContent = '正在发送这局进度…';
    import('./browser-sync.js').then(async (sync) => {
      await sync.sendPractice(await savedRunId(id));
      note.textContent = '已发送。在另一台设备打开「我的战绩 → 设备同步」点「接着练」，或运行 textdesk pickup。';
    }).catch((error) => { note.textContent = error.message; control.disabled = false; });
  }
  if (data.choice) {
    for (const choice of portal.querySelectorAll('[data-choice]')) {
      choice.setAttribute('aria-pressed', String(choice === control));
    }
  }
  if ('copy' in data && room) copyInvite();
  if ('copyTerminal' in data && room?.practice) {
    const level = difficultyOf(room.difficulty);
    copyText('textdesk practice' + (level === 'easy' ? '' : ' ' + level), '终端练习命令', '终端命令已复制。');
  }
  if ('terminalInvite' in data && route?.code) showTerminalInvite();
  if ('installTerminal' in data) showTerminalInstall();
  if (data.copyCommand) copyCommand(look(data.copyCommand));
  if (data.copyReceipt) copyText(location.origin + receiptPath(data.copyReceipt), '本局战绩链接', '本局战绩链接已复制。');
  if (sound && !audioContext && !('sound' in data)) enableAudio();
  if ('sound' in data) {
    sound = !sound;
    deviceStore.setItem('night-sound', sound ? 'on' : 'off');
    if (sound) enableAudio().then(() => beep(520));
    updateSoundLabel();
  }
  if (data.act) {
    action(data.act, data.round ? {round:data.round} : undefined);
    if (data.act === 'rematch' && room?.practice) focusTyping();
  }
  if ('nextReady' in data) action('next-ready', {round:data.round, value:data.nextReady === 'true'});
  if (data.reopenLobby && room?.reopenLobby === 'open') action('reopen-lobby', {round:data.reopenLobby});
  if (data.seat !== undefined) {
    if (route.watch) openStoredRoom(room.code);
    else action('sit', {seat:Number(data.seat)});
  }
  if (data.ready !== undefined) action('ready', { value: data.ready === 'true' });
  if (data.roomMode) action('mode', { mode: data.roomMode });
  if (data.roomDifficulty) action('difficulty', { difficulty: data.roomDifficulty });
  if (data.roomInputRule) action('input-rule', {inputRule:data.roomInputRule});
  if (data.follow) { selected = data.follow; updateArena(); }
  if (data.cheer) action('cheer', { kind: data.cheer });
  if ('seats' in data) { showSeats = !showSeats; updateArena(); }
  if ('skip' in data && room?.round) {
    const current = room.round;
    dialogBody('跳过当前段？', `<p class="quiet">跳过后会记录该段状态，并转交给下一位。</p>
      <div class="button-row typing-row"><button class="btn ghost" data-close>继续录入</button><button class="btn primary" data-confirm-skip="${current.active}" data-round="${current.id}">确认跳过</button></div>`);
  }
  if (data.confirmSkip !== undefined) {
    portal.close();
    action('skip', { turn: Number(data.confirmSkip), round: data.round });
  }
  if ('endRound' in data && room?.phase === 'playing' && room.host === room.self) {
    dialogBody(room.practice ? '结束练习？' : '结束录入？', `<p class="quiet">${room.practice
      ? '按当前进度生成本地练习记录。' : '将生成本次录入记录。尚未提交的成员或段落会标记为未完成。'}</p>
      <div class="button-row typing-row"><button class="btn ghost" ${room.practice ? 'data-resume-practice' : 'data-close'} autofocus>${room.practice ? '继续练习' : '继续录入'}</button><button class="btn primary" data-confirm-end="${room.round.id}">确认结束</button></div>`);
  }
  if (data.confirmEnd) {
    portal.close();
    action('end-round', { round: data.confirmEnd });
  }
  if (data.report) {
    game.classList.toggle('report-mode', data.report === 'on');
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (data.report === 'on') toast('已进入简洁视图。');
  }
});

game.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!['find-form', 'create-form', 'join-form'].includes(form.id)) return;
  event.preventDefault();
  const errorField = form.querySelector('.form-error');
  const submitter = event.submitter;
  const chosen = Object.fromEntries(new FormData(form));
  errorField.textContent = '';
  if (form.id === 'find-form') {
    try {
      const target = inviteTarget(chosen.invite, location.origin);
      const path = invitePath(target);
      if (target.origin === location.origin) go(path);
      else location.assign(target.origin + path);
    } catch (error) { errorField.textContent = error.message; }
    return;
  }
  const creating = form.id === 'create-form';
  const watch = !creating && (route.watch || submitter?.value === 'watch');
  if (!creating && !watch && form.querySelector('[value=sit]')?.hidden) {
    errorField.textContent = '当前还不能入座，有空位时会自动提示。';
    return;
  }
  if (!watch && !chosen.nickname.trim()) {
    errorField.textContent = '请输入显示名称。';
    form.elements.nickname.focus();
    return;
  }
  const context = route;
  if (context.entryBusy) return;
  if (!creating && watch && storedRoom(roomSlot(context.code,true))) {
    openStoredRoom(roomSlot(context.code,true));
    return;
  }
  const buttons = [...form.querySelectorAll('button')];
  form.dataset.sending = 'true';
  buttons.forEach((button) => { button.disabled = true; });
  context.entryBusy = true;
  let entry;
  try {
    const mode = form.querySelector('[data-choice][aria-pressed=true]')?.dataset.choice;
    const data = creating ? {nickname:chosen.nickname, name:chosen.name, mode} :
      {nickname:chosen.nickname, watch, requireSeat:!watch, ...(context.entryRetry && {generation:context.entryGeneration})};
    const sameRole = creating ? [] : (context.pendingEntries ?? []).filter((e) => e.ownTab && e.code === context.code &&
      e.data.nickname === data.nickname && Boolean(e.data.watch) === watch);
    const matches = (e) => e && entryRequests.has(e.key) && e.data.nickname === data.nickname &&
      Boolean(e.data.watch) === watch && e.data.name === data.name && e.data.mode === data.mode;
    if (!matches(form.entryRequest) && sameRole.length > 1) {
      dialogBody('选择要找回的入房申请', '<div class="form-set">' + sameRole.map((e) => entryButton(e,'ghost',true)).join('') + '</div>');
      return;
    }
    const prior = matches(form.entryRequest) ? form.entryRequest : sameRole[0];
    if (matches(prior)) entry = prior;
    else {
      const supported = creating ? (await api('/health', {signal:context.controller.signal})).entryRetry : context.entryRetry;
      if (route !== context) return;
      entry = supported ? newEntry(location.origin, creating ? null : context.code, data) : {code:creating ? null : context.code, data};
      if (entry.key) {
        form.entryRequest = entry;
        const saved = entryRequests.save(entry);
        if (!saved.tabSaved && !saved.deviceSaved) storageError();
        else if (!saved.deviceSaved) toast('当前浏览器只在这个标签页保存了申请，收到确认前请保留这个标签页。', true);
      }
    }
    await receiveEntry(context, entry);
  } catch (error) {
    if (route !== context || error.name === 'AbortError') return;
    if (entry?.key && entryRejected(error.status)) { entryRequests.remove(entry.key); form.entryRequest = null; }
    refreshPending();
    if (!creating && [409, 410].includes(error.status)) await loadEntry(context, chosen.nickname, error.message);
    else if (entry?.key && !entryRejected(error.status)) errorField.textContent = '尚未收到确认。' +
      (error.status ? error.message + ' ' : '') + '稍后再点一次即可找回这次申请。';
    else errorField.textContent = error.status ? error.message : '暂时连不上服务。请检查网络后再试。';
  } finally {
    context.entryBusy = false;
    delete form.dataset.sending;
    buttons.forEach((button) => { button.disabled = button.hidden; });
  }
});

window.addEventListener('textdesk-storage-error', storageError);
window.addEventListener('pagehide', () => route?.practice?.pause());
document.addEventListener('visibilitychange', () => {
  if (document.hidden && route?.practice?.phase === 'playing') {
    route.practice.pause();
    room = route.practice.snapshot();
  }
  updateClock();
});
recoverHistory().catch(storageError);
window.addEventListener('popstate', navigate);
navigate();

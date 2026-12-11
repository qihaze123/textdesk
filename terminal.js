#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { EditOutbox } from './public/edit-outbox.js';
import { roomEditJournal } from './public/room-edit-journal.js';
import { fileEditStore } from './terminal/edit-store.js';
import { DeviceSync, handoffLabel, newHandoffs, syncLabel } from './public/device-sync.js';
import { chooseDraft, deviceMenu, practiceTransfers, sentLabel } from './terminal/device-menu.js';
import { isReviewChar, reviewAfter, reviewNextLabel, reviewPlan, reviewSet, reviewStatus } from './public/review.js';
import { invitePath, recentRooms, seatUnavailable, terminalInviteCommands, watchAvailability } from './public/invite.js';
import { confirmedEntry, entryLabel, entryPath, entryRejected, newEntry, pendingEntries } from './public/entry-request.js';
import { difficultyFilters, modeFilters, personalRecord, receiptId, recordDetail, recoverPastPage, roomRecorder } from './public/history.js';
import { fileHistory } from './terminal/history-store.js';
import { withFileLock } from './terminal/file-lock.js';
import { expireRoom, memberProfile, writeSetting as write } from './terminal/member-profile.js';
import { historyMenus, printHistory, transfer } from './terminal/history-menu.js';
import { Practice } from './public/practice.js';
import { rememberPracticeRecords } from './public/prompts.js';
import { acceptsDraft, chars, judgeCommit, maxCommitLength, nextInputSequence } from './public/rules.js';
import { allReady, capacity, difficultyNames, difficultyOf, inputModes, inputRuleNames, inputRuleOf, lobbyAction, memberChoiceLabel, modeNames, nextRoundReady, playerTurnStarting, reactions, readingCredit, readingLicense, readingSources, roundMember, xiaoheKeyMode } from './public/session-labels.js';
import { judgeXiaoheKeys, XiaoheKeys } from './public/xiaohe-keys.js';
import { readTerminal } from './terminal/input.js';
import { menuKeys, retainMenuChoices } from './terminal/menu.js';
import { renderFrame } from './terminal/render.js';
import { plain, screen } from './terminal/screen.js';
import { inviteTarget, RoomClient, roomRequest, serverOrigin } from './terminal/room-client.js';
import { localOrigin, openService, stopService } from './terminal/local-service.js';

const practiceInputs = {...inputModes, [xiaoheKeyMode]:inputRuleNames[xiaoheKeyMode]};
const help = [
  '文本协作台 · 终端版',
  '  textdesk                           打开主菜单',
  '  textdesk practice [档位]           单人练习（easy / medium / hard / devil）',
  '  textdesk review [档位或战绩编号]    复练错字本或指定一局，支持完整战绩链接',
  '    --char 字                        只练这个待练字的原句',
  '  textdesk history [关键词]           按题目、房间名或记录编号查战绩',
  '    --mode solo|race|relay|review     筛选玩法',
  '    --difficulty easy|medium|hard|devil  筛选难度，--page 页码 翻页',
  '  textdesk rooms                     按名称找回最近房间',
  '  textdesk result 编号或战绩链接       打开自己保存的某一局',
  '  textdesk pair                      为自己的另一台设备生成配对码',
  '  textdesk link 配对码 --server 地址   关联个人战绩和错字本',
  '  textdesk sync                      立即同步已关联的设备',
  '  textdesk send [单练编号]            把最近或指定的待续单练发到已关联设备',
  '  textdesk pickup [单练编号]          接着练其他已关联设备发来的单练',
  '  textdesk resume [编号或练习链接]    继续上次单练，或打开指定进度',
  '  textdesk export 文件.json          导出个人战绩',
  '  textdesk export 文件.json --drafts  连同待续单练一起导出',
  '  textdesk import 文件.json          合并战绩并恢复备份里的待续单练',
  '  textdesk create                    开房',
  '  textdesk join 链接                 加入房间（加 --watch 可仅查看）',
  '  textdesk config [地址或 local]      查看或保存自己的服务，local 恢复本机自动',
  '  textdesk stop                      停止由本命令启动的本机服务',
  '  textdesk --server http://主机:3000  临时指定自己的服务',
  '  textdesk --profile 成员代号         分开保存成员状态',
  '  textdesk update                    从固定发布地址更新终端',
  '  textdesk --version                 查看本机命令的版本',
  '  textdesk --input xiaohe            使用内置小鹤双拼（也可选 pinyin 或 system）',
  '  textdesk practice --input xiaohe-keys  单练小鹤键位，两键匹配自动过字',
  '',
  '录入时使用本机输入法。Ctrl+G 打开操作，Ctrl+C 退出。'
].join('\n');

const argumentOptions = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  watch: { type: 'boolean' },
  drafts: { type: 'boolean' },
  char: { type:'string' },
  mode: { type:'string' },
  difficulty: { type:'string' },
  page: { type:'string' },
  input: { type: 'string' },
  server: { type: 'string' },
  profile: { type: 'string', default: 'default' }
};

let Composer;
async function loadComposer() { Composer ??= (await import('./public/composer.js')).Composer; }

try {
  const { values, positionals: [command, argument, extra] } = parseArgs({
    options: argumentOptions, allowPositionals: true
  });
  if (values.version) console.log('textdesk ' + JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version);
  else if (values.help) console.log(help);
  else if (command === 'update') {
    if (argument !== undefined || Object.keys(values).some((key) => key !== 'profile')) throw Error('用法：textdesk update');
    const { updateTerminal } = await import('./terminal/update.js');
    console.log(await updateTerminal());
  }
  else {
    if (extra || (command && !['practice', 'join', 'create', 'config', 'stop', 'history', 'rooms', 'resume', 'review', 'result', 'export', 'import', 'pair', 'link', 'sync', 'send', 'pickup'].includes(command)) ||
        (argument !== undefined && !['join', 'config', 'practice', 'review', 'resume', 'result', 'export', 'import', 'link', 'history', 'send', 'pickup'].includes(command)) || (values.watch && command !== 'join') ||
        (values.drafts && command !== 'export') || (command !== 'history' && [values.mode, values.difficulty, values.page].some((v) => v !== undefined))) {
      throw new Error('命令格式不正确。用 --help 查看用法。');
    }
    let historyFilter;
    if (command === 'history') {
      const {mode = 'all', difficulty = 'all', page = '1'} = values;
      if (!Object.hasOwn(modeFilters, mode) || !Object.hasOwn(difficultyFilters, difficulty)) throw new Error('未知战绩玩法或难度，用 --help 查看可选项。');
      if (!/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page))) throw new Error('页码须为正整数。');
      if (argument && argument.length > 240) throw new Error('战绩关键词最多 240 个字符。');
      historyFilter = {mode, difficulty, page:Number(page), query:argument?.trim() || ''};
    }
    if (command === 'practice' && argument !== undefined && !Object.hasOwn(difficultyNames, argument)) throw new Error('未知练习难度。');
    const reviewId = command === 'review' && argument && !Object.hasOwn(difficultyNames,argument) ? receiptId(argument) : null;
    if (values.char !== undefined && (command !== 'review' || !isReviewChar(values.char))) throw new Error('用 textdesk review --char 字 指定一个待练字。');
    if (command === 'review' && argument && !Object.hasOwn(difficultyNames,argument) && !reviewId) throw new Error('请输入练习档位、战绩编号或完整战绩链接。');
    if (!/^[\w-]{1,40}$/.test(values.profile)) throw new Error('会话代号须为 1–40 位英文、数字、下划线或连字符。');
    const storage = loadProfile(values.profile);
    const localCommand = storage.command;
    const inputMode = values.input ?? storage.profile.inputMode ?? 'system';
    if (!Object.hasOwn(practiceInputs, inputMode)) throw new Error('输入方式可用 system、xiaohe、pinyin 或 xiaohe-keys。');
    const override = values.server ?? (process.env.NIGHT_SERVER || undefined);
    const origin = override === undefined ? storage.server : serverOrigin(override);
    const old = storage.practiceHistory.loadResult();
    if (old?.round?.result) storage.journal.add([personalRecord(old)]);
    if (command === 'result') {
      const id = receiptId(argument);
      if (!id) throw new Error('请输入一局的战绩编号或完整战绩链接。');
      const row = await findReviewRecord(storage, id);
      if (!row) throw new Error('此设备没有这局战绩，可关联原设备或导入战绩备份。');
      const lines = recordDetail(row);
      lines.push('本档表现  ' + localCommand + ' history --mode ' + row.mode + ' --difficulty ' + row.difficulty);
      if (row.mistakes?.length || row.mode === 'review') {
        lines.push(reviewStatus(reviewAfter(storage.journal.list(),row)), '复练命令  ' + localCommand + ' review ' + row.id);
      }
      console.log(lines.join('\n'));
    } else if (command === 'pair') {
      const originForCode = storage.device.readLink()?.origin ?? await openService(origin, storage.directory, new AbortController().signal);
      const pair = await storage.device.pair(originForCode);
      console.log('配对码 ' + pair.code + ' · 五分钟内有效。\n在自己的另一台设备打开 ' + pair.origin + '/history ，或运行\ntextdesk link ' + pair.code + ' --server ' + pair.origin);
      console.log(syncLabel(await storage.device.sync()));
    } else if (command === 'link') {
      if (!argument) throw new Error('请运行 textdesk link 配对码 --server 生成此码的服务地址。');
      await storage.device.enroll(origin ?? localOrigin(), argument);
      console.log(syncLabel(await storage.device.sync()));
    } else if (command === 'sync') {
      console.log(syncLabel(await storage.device.sync({verifyLegacy:true})));
    } else if (command === 'send') {
      console.log(sentLabel(await storage.device.sendPractice(chooseDraft(storage.journal,argument))));
    } else if (command === 'pickup' && (!process.stdin.isTTY || !process.stdout.isTTY)) {
      const offered = argument ? [] : await storage.device.handoffs();
      const items = newHandoffs(offered);
      const id = argument ? receiptId(argument) : items.length === 1 && items[0].id;
      if (argument && !id) throw new Error('请输入有效的单练编号。');
      if (id) console.log('本机已保存，运行 ' + localCommand + ' resume ' + (await storage.device.receivePractice(id, items.find((item) => item.id === id)?.version)).id + ' 打开。');
      else if (items.length) console.log(items.map((item) => handoffLabel(item) + '\n  ' + localCommand + ' pickup ' + item.id).join('\n'));
      else console.log(offered.some((item) => !item.mine && item.localId) ? '发来的进度都已接收。使用 ' + localCommand + ' resume 继续本机练习，或用 ' + localCommand + ' history 查看成绩。' : '暂无其他设备发来的单练。');
    } else if (command === 'export' || command === 'import') {
      console.log(transfer(storage.journal, command, argument, values.drafts));
      if (command === 'import' && storage.device.readLink()) {
        try { console.log(syncLabel(await storage.device.sync())); } catch (e) { console.error(e.message); }
      }
    } else if (command === 'rooms' && (!process.stdin.isTTY || !process.stdout.isTTY)) {
      const rooms = rememberedRooms(storage.profile);
      console.log(['最近房间 · ' + rooms.length, ...rooms.map((room) => room.name + (room.watch ? ' · 仅查看' : '') + '  ' + room.link)].join('\n'));
    } else if (command === 'history' && (!process.stdin.isTTY || !process.stdout.isTTY)) {
      const rows = storage.journal.list();
      if (storage.journal.warning) console.error(storage.journal.warning);
      console.log(printHistory(rows, historyFilter));
    } else if (command === 'config') {
      if (argument !== undefined) setServer(storage, argument.trim());
      console.log(storage.server ?? '本机自动（' + localOrigin() + '）');
    } else if (command === 'stop') {
      console.log(await stopService(origin, storage.directory) ? '本机服务已停止。' : '当前地址没有由 textdesk 启动的本机服务。');
    } else {
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互式终端里运行。');
      if (reviewId) await findReviewRecord(storage, reviewId, true);
      if (inputMode !== 'system') await loadComposer();
      run({ command, argument, reviewId, reviewChar:values.char, watch: values.watch, origin, storage, inputMode, historyFilter });
    }
  }
} catch (error) {
  console.error(plain(error.message));
  process.exitCode = 1;
}

async function findReviewRecord(storage, id, refresh = false) {
  let [row] = storage.journal.rows([id]);
  if (storage.device.readLink() && (refresh || !row || row.reviewSource && !storage.journal.rows([row.reviewSource]).length)) {
    try { await storage.device.sync(); }
    catch (error) { if (!row) throw error; }
    [row] = storage.journal.rows([id]);
  }
  return row;
}

function loadProfile(profileName) {
  const homeDirectory = homedir();
  const stateRoot = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || join(homeDirectory, 'AppData', 'Local')
    : process.env.XDG_STATE_HOME || (process.platform === 'darwin'
      ? join(homeDirectory, 'Library', 'Application Support') : join(homeDirectory, '.local', 'state'));
  const directory = process.env.TEXT_COLLAB_PROFILE_DIR || join(stateRoot, 'text-collab-terminal');
  const journal = fileHistory(directory, profileName);
  const members = memberProfile(directory, profileName);
  const serverFile = join(directory, profileName + '.server');
  const practiceFile = join(directory, profileName + '.practice');
  const linkFile = join(directory, profileName + '.device');
  const resultFile = practiceFile + '-result';
  const withTopics = (operation) => withFileLock(directory, profileName + '-topics', operation);
  let server = null;
  try { server = serverOrigin(readFileSync(serverFile, 'utf8')); }
  catch { /* A missing or invalid setting selects automatic local discovery. */ }

  const device = new DeviceSync({ journal,
    readLink() {
      try { return JSON.parse(readFileSync(linkFile, 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    writeLink(link) { write(linkFile, JSON.stringify(link)); storage.onLinkChange?.(); }
  });
  const storage = {
    command:profileName === 'default' ? 'textdesk' : 'textdesk --profile=' + profileName,
    directory, profile:members.profile, members, server, journal, device,
    roomEdits:fileEditStore(join(directory, profileName + '.room-edits')),
    practiceHistory: {
      rotate(draw) {
        return withTopics(() => {
          let used = this.load();
          if (used == null) {
            const ids = journal.ids().filter((id) => id.startsWith('solo-'));
            used = rememberPracticeRecords(used, journal.rows(ids));
          }
          return draw(used ?? {});
        });
      },
      load() {
        try { return JSON.parse(readFileSync(practiceFile, 'utf8')); }
        catch (error) {
          if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
          throw error;
        }
      },
      save: (used) => write(practiceFile, JSON.stringify(used)),
      savePractice(change) {
        const id = journal.savePractice(change);
        if (change.value.round) withFileLock(directory, profileName + '-recent', () => {
          const state = change.value, previous = this.loadResult();
          if ((previous?.round?.finishedAt ?? 0) <= state.round.finishedAt) {
            write(resultFile, JSON.stringify({...state, round:{...state.round, id}}));
          }
        });
        return id;
      },
      loadResult() {
        try { return JSON.parse(readFileSync(resultFile, 'utf8')); } catch { return null; }
      }
    },
    saveServer(address) { write(serverFile, address ?? ''); this.server = address; }
  };
  journal.onImportPractice = (rows) => withTopics(() => {
    const old = storage.practiceHistory.load();
    const next = rememberPracticeRecords(old, rows);
    if (next !== old) storage.practiceHistory.save(next);
  });
  return storage;
}

function rememberedRooms(profile) {
  return recentRooms(Object.keys(profile.passes), (link) => profile.visits?.[link], profile.last);
}

function setServer(storage, value) {
  const address = value && value !== 'local' ? serverOrigin(value) : null;
  try { storage.saveServer(address); }
  catch {
    throw new Error('无法保存自己的服务地址。');
  }
  return address;
}

function run({ command, argument, reviewId, reviewChar, watch, origin, storage, inputMode, historyFilter }) {
  const input = process.stdin, output = process.stdout;
  const wasRaw = input.isRaw ?? false;
  const { profile } = storage;
  let ownOrigin = origin;

  const view = { state: null, typing: null, overlay: null, selected: null, connected: false,
    composer: null,
    drafts: new Map(), message: '', cheer: '', now: Date.now(), report: false, scroll: 0 };
  const roomEntry = new AbortController();
  let client, practice, pending, messageTimer, cheerTimer, lastFrame, maxScroll, seatWatch;
  let clockOrigin = 0, sequence = 0, draftTimer, lastDraftAt = -Infinity;
  function details(title, lines, cancel, review) { view.scroll = 0; view.overlay = { kind:'details', title, lines, cancel, review }; requestRender(); return view.overlay; }
  const transfers = practiceTransfers({device:storage.device, journal:storage.journal, menu:openMenu, perform, tell, resume:resumeRun});
  const devices = deviceMenu({ device:storage.device, menu:openMenu, field, details, tell, perform, transfers,
    preferred:() => ownOrigin ?? localOrigin(), open:() => openService(ownOrigin, storage.directory, roomEntry.signal) });
  const history = historyMenus({ liveDrafts, journal: storage.journal, menu: openMenu, field, tell, startReview, devices, details, resumeMenu,
    currentOverlay:() => view.overlay });
  let actions = Promise.resolve();

  let renderTimer, renderDue = Infinity;
  let syncTimer, periodic, practiceWatch;
  function liveDrafts() {
    practiceWatch ??= storage.journal.observePractice((change) => {
      const previous = view.overlay;
      if (!previous?.refreshPractice) return;
      const next = previous.refreshPractice(change);
      if (next) next.notice = retainMenuChoices(previous, next) ? previous.notice : '所选项目已变化，请重新选择。';
    });
    return practiceWatch.list();
  }
  function backgroundSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => storage.device.sync().then((result) => {
      if (result?.received) {
        view.reviewSet = resultReview(view.state);
        view.overlay?.refresh?.();
        requestRender();
      }
    }).catch(() => {}), 350);
    syncTimer.unref();
  }
  function watchLink() {
    clearInterval(periodic);
    if (storage.device.readLink()) {
      storage.journal.onAdd = backgroundSync;
      periodic = setInterval(backgroundSync, 30_000);
      periodic.unref();
      backgroundSync();
    } else storage.journal.onAdd = null;
  }
  storage.onLinkChange = watchLink;
  watchLink();
  function requestRender(delay = 50) {
    const due = performance.now() + delay;
    if (due >= renderDue) return;
    clearTimeout(renderTimer);
    renderDue = due;
    renderTimer = setTimeout(render, delay);
  }

  function render() {
    clearTimeout(renderTimer);
    renderDue = Infinity;
    view.now = performance.now() + clockOrigin;
    if (practiceWatch && !view.overlay?.refreshPractice) {
      practiceWatch.close();
      practiceWatch = null;
    }
    const frame = screen(view, output.columns, output.rows);
    maxScroll = frame.scrollLimit;
    const patch = renderFrame(lastFrame, frame);
    lastFrame = frame;
    if (patch) output.write(patch);
    const round = view.state?.round;
    const progressOpen = view.overlay?.kind === 'progress';
    if ((!view.overlay || progressOpen) && ['playing', 'countdown'].includes(view.state?.phase) && round?.startAt != null) {
      const nextSecond = (start) => 1000 - ((view.now - start) % 1000 + 1000) % 1000;
      const mainClock = view.state.phase === 'playing' && !view.state.practice ? round.endAt ?? round.startAt : round.startAt;
      const turnStart = progressOpen ? null : round.turns?.[round.active]?.startAt;
      requestRender(Math.min(nextSecond(mainClock), turnStart == null ? Infinity : nextSecond(turnStart)) + 2);
    }
  }

  function tell(text) {
    requestRender();
    view.message = text;
    clearTimeout(messageTimer);
    if (text) messageTimer = setTimeout(() => { view.message = ''; requestRender(); }, 4500);
  }

  function saveProfile(edit) {
    try {
      storage.members.update(edit);
      return true;
    } catch {
      tell(storage.members.warning);
      return false;
    }
  }

  function ring() {
    if (profile.sound) output.write('\x07');
  }

  function openMenu(title, options, cancel = null) {
    requestRender();
    view.overlay = { kind: 'menu', title, index: 0, cancel,
      items: options.map(([label, select, id], index) => ({ label, select, id, key: menuKeys[index] })) };
    return view.overlay;
  }

  function refreshRoomMenu() {
    const previous = view.overlay;
    if (!previous?.refreshRoom) return;
    const next = previous.refreshRoom();
    if (next) next.notice = retainMenuChoices(previous, next) ? previous.notice : '所选操作已变化，请重新选择。';
  }

  function field(label, value, limit, hint, submit, cancel = home) {
    requestRender();
    view.overlay = { kind: 'field', label, value, limit, hint, submit, cancel };
    return view.overlay;
  }

  function stopSeatWatch() {
    seatWatch?.abort();
    seatWatch = null;
  }

  function reset() {
    stopSeatWatch();
    clearComposition();
    practice?.pause();
    client?.close();
    client = null;
    practice = null;
    clearTimeout(cheerTimer);
    clockOrigin = 0;
    Object.assign(view, { state: null, typing: null, overlay: null, selected: null, invite:null, reviewSet:null, connected: false,
      cheer: '', report: false, scroll: 0 });
    syncComposer();
    view.drafts.clear();
    tell('');
  }

  function home() {
    reset();

    storage.members.refresh();
    const options = [
      ['单人练习', () => chooseDifficulty(startPractice, home)],
      ['开房', startCreate],
      ['加入房间', () => joinField(false)],
      ['仅查看', () => joinField(true)]
    ];
    options.push(['我的战绩', () => history.personal(home)]);
    const entries = outstanding();
    if (entries.length) options.push(['待确认的房间申请 · ' + entries.length, () => entryMenu(entries, home)]);
    const suffix = [];
    const device = storage.device.readLink();
    const rooms = rememberedRooms(profile);
    if (rooms.length === 1) suffix.push([(rooms[0].watch ? '继续查看 · ' : '恢复上次会话 · ') + rooms[0].name, () => findRoom(rooms[0].link, false)]);
    else if (rooms.length) suffix.push(['最近房间 · ' + rooms.length, () => recentMenu()]);
    suffix.push(['设置自己的服务', configureServer], ['输入方式 · ' + practiceInputs[inputMode], () => chooseInput(home)],
      [profile.sound ? '关闭提示音' : '开启提示音', () => { toggleSound(); home(); }], ['退出', exit]);
    let recent = storage.practiceHistory.loadResult();
    function show(change) {
      const drafts = liveDrafts();
      if (change && !change.scores && !change.countChanged && drafts.length !== 1) return;
      const items = [...options];
      if (drafts.length === 1) items.push(['继续上次单练 · ' + draftLabel(drafts[0]), () => resumeRun(drafts[0].id), drafts[0].id]);
      else if (drafts.length) items.push(['待续单练 · ' + drafts.length + ' 局', () => resumeMenu(home), 'draft-list']);
      if (device) items.push(['接收其他设备的单练', () => transfers.open(home,true)]);
      if (change?.scores) recent = storage.practiceHistory.loadResult();
      if (recent) items.push(['最近单练记录', () => startPractice(recent.difficulty, recent)]);
      const menu = openMenu('工作区 · ' + (ownOrigin ?? '本机自动'), items.concat(suffix));
      menu.refreshPractice = show;
      return menu;
    }
    if (storage.members.warning || storage.journal.warning) tell(storage.members.warning || storage.journal.warning);
    return show();
  }

  function recentMenu(offset = 0) {
    const rooms = rememberedRooms(storage.members.refresh());
    if (!rooms.length) { home(); tell('这个终端还没有可恢复的房间。'); return; }
    const items = rooms.slice(offset, offset + 8).map((room) => [
      room.name + (room.watch ? ' · 仅查看' : '') + ' · ' + room.host + ' / ' + room.code, () => findRoom(room.link, false)
    ]);
    if (offset) items.push(['上一页', () => recentMenu(offset - 8)]);
    if (offset + 8 < rooms.length) items.push(['下一页', () => recentMenu(offset + 8)]);
    items.push(['返回', home]);
    openMenu('最近房间 · ' + rooms.length, items, home);
  }

  function configureServer() {
    field('自己的服务地址', ownOrigin ?? '', 320, '填完整的 HTTP 或 HTTPS 地址。清空后回车，即恢复本机自动。', (value) => {
      try {
        ownOrigin = setServer(storage, value);
        home();
        tell('已保存自己的服务设置。');
      } catch (error) {
        tell(error.message);
      }
    });
  }

  function chooseDifficulty(select, cancel, current) {
    openMenu('选择难度', Object.entries(difficultyNames).map(([key, label]) =>
      [label + (current === key ? '（当前）' : ''), () => select(key)]), cancel);
  }

  function activeInputMode() {
    const {state} = view;
    if (!state || state.practice) return inputMode;
    const rule = state.phase === 'lobby' ? state.inputRule : state.round?.inputRule;
    if (rule === xiaoheKeyMode) return xiaoheKeyMode;
    return inputMode === xiaoheKeyMode ? 'xiaohe' : inputMode;
  }

  function syncComposer() {
    const mode = activeInputMode();
    if (mode === 'system') view.composer = null;
    else if (view.composer?.mode !== mode) view.composer = mode === xiaoheKeyMode ? new XiaoheKeys() : new Composer(mode);
  }

  function chooseInput(back) {
    const choices = view.state && !view.state.practice ? inputModes : practiceInputs;
    openMenu('输入方式', Object.entries(choices).map(([mode, label]) =>
      [label + (mode === activeInputMode() ? '（当前）' : ''), () => perform(async () => {
        if (mode !== 'system') await loadComposer();
        clearComposition();
        inputMode = mode;
        syncComposer();
        const saved = saveProfile((current) => { current.inputMode = mode; });
        back();
        tell(saved ? mode === 'system' ? '已使用系统输入法。' : mode === xiaoheKeyMode
          ? '切到英文键盘，键码匹配后自动过字。' : '切到英文键盘输入拼音，空格或数字选字。'
          : '输入方式仅在当前终端生效，请检查本机存档。');
      })]), back);
  }

  function startReview(level, sourceId, {again, char} = {}) {
    const rows = history.records();
    const current = view.state && personalRecord(view.state);
    const available = current && !rows.some((r) => r.id === current.id) ? [...rows, current] : rows;
    const set = reviewSet(available, level, sourceId);
    if (set.missing) return tell('此设备没有这局战绩，可关联原设备或导入战绩备份。');
    const drill = (items) => {
      const plan = reviewPlan(items, sourceId, char);
      if (!plan) return tell('「' + char + '」目前没有待练记录。可从我的战绩打开错字本。');
      startPractice(plan.difficulty, null, null, plan.prompt);
    };
    if (again && set.original?.length) return drill(set.original);
    if (set.pending.length || char !== undefined) return drill(set.pending);
    const options = [];
    if (set.original?.length) options.push(['重练一组原句', () => drill(set.original)]);
    if (set.source) options.push(['回看原局战绩', () => history.record(set.source, home)]);
    options.push(['返回工作区', home]);
    openMenu(reviewStatus(set), options, home);
  }

  function draftLabel(draft) {
    return draft.prompt.title + ' · ' + difficultyNames[difficultyOf(draft.difficulty)] + ' · ' +
      draft.record.position + '/' + chars(draft.prompt.text).length + ' 字符';
  }

  function resumeMenu(back, offset = 0) {
    const drafts = liveDrafts();
    offset = Math.min(offset, Math.max(0, Math.floor((drafts.length - 1) / 8) * 8));
    const items = drafts.slice(offset, offset + 8).map((draft) => [
      draftLabel(draft), () => resumeRun(draft.id), draft.id
    ]);
    if (offset) items.push(['上一页', () => resumeMenu(back, offset - 8)]);
    if (offset + 8 < drafts.length) items.push(['下一页', () => resumeMenu(back, offset + 8)]);
    items.push(['返回', back]);
    const menu = openMenu('待续单练 · ' + drafts.length + ' 局', items, back);
    menu.refreshPractice = () => resumeMenu(back, offset);
    menu.backLabel = '返回';
    return menu;
  }

  function resumeRun(value) {
    const id = value && receiptId(value);
    const draft = value ? id && storage.journal.practiceHead(id) : storage.journal.drafts()[0];
    if (draft && !draft.status) return startPractice(draft.difficulty, null, draft);
    const row = id && storage.journal.rows([id])[0];
    home();
    if (row) history.record(row, home);
    else tell(value ? '未找到这份单练进度。' : '暂无待续的单练。');
  }

  function startPractice(level, saved, draft, reviewPrompt) {
    reset();
    practice = new Practice({ ...storage.practiceHistory, onSeparate:() => tell('另一窗口也在练这题，本窗口的进度已另存。'),
      onError:() => tell('本机存档失败，请检查磁盘可用空间。') });
    if (!practice.restore(saved) && !practice.resume(draft)) practice.start(level, reviewPrompt);
    acceptState(practice.snapshot());
  }

  function outstanding() {
    return pendingEntries(Object.values(storage.members.refresh().entries ?? {}));
  }

  function entryMenu(entries, back, alternative, offset = 0) {
    const items = entries.slice(offset, offset + 6).map((entry) => [
      '重试' + entryLabel(entry) + ' · ' + new URL(entry.origin).host, () => perform(() => submitEntry(entry))
    ]);
    if (offset) items.push(['上一页', () => entryMenu(entries, back, alternative, offset - 6)]);
    if (offset + 6 < entries.length) items.push(['下一页', () => entryMenu(entries, back, alternative, offset + 6)]);
    if (alternative) items.push(alternative);
    items.push(['返回', back]);
    openMenu('待确认的房间申请', items, back);
  }

  function prepareEntry(origin, code, data, supported) {
    if (!supported) return {origin, code, data};
    const entry = newEntry(origin, code, data);
    saveProfile((current) => { (current.entries ??= {})[entry.key] = entry; });
    return entry;
  }

  async function submitEntry(entry) {
    stopSeatWatch();
    const {origin, code, data, key} = entry;
    try {
      const result = await roomRequest(origin, entryPath(code), {data:key ? {...data, attempt:key} : data,
        method:key ? 'PUT' : 'POST', signal:roomEntry.signal});
      enter({origin, ...confirmedEntry(result, code), watch:Boolean(data.watch)}, data.nickname, false, key);
    } catch (error) {
      if (roomEntry.signal.aborted) return;
      if (key && !entryRejected(error.status)) {
        const forget = () => {
          saveProfile((current) => { if (current.entries) delete current.entries[key]; });
          home();
        };
        openMenu('尚未收到确认 · ' + entryLabel(entry), [
          ['重试这次申请', () => perform(() => submitEntry(entry))], ['稍后处理', home],
          ['放弃找回这次申请', () => openMenu('放弃后将无法用这次申请找回身份', [['保留申请', home], ['确认放弃', forget]], home)]
        ], home);
        tell(error.message);
        return;
      }
      if (key) saveProfile((current) => { if (current.entries) delete current.entries[key]; });
      if (code && [409, 410].includes(error.status)) await chooseSeat({origin, code, watch:Boolean(data.watch)}, data.nickname, error.message);
      else { home(); tell(error.message); }
    }
  }

  function startCreate() {
    const entries = outstanding().filter((entry) => !entry.code);
    if (entries.length) entryMenu(entries, home, ['另外开一个房间', createFields]);
    else createFields();
  }

  function createFields() {
    field('显示名称', profile.nickname, 16, 'Ctrl+U 可清空上次的显示名称。', (nickname) => {
      if (!nickname.trim()) return tell('请输入显示名称。');
      const nameField = () => field('会话名称', '', 24, '可留空，默认使用「文本录入协作」。', (name) => {
        openMenu('选择录入方式', Object.entries(modeNames).map(([mode, label]) =>
          [label, () => perform(async () => {
            tell('正在准备你的服务…');
            const origin = await openService(ownOrigin, storage.directory, roomEntry.signal);
            const info = await roomRequest(origin, '/health', {signal:roomEntry.signal});
            await submitEntry(prepareEntry(origin, null, {nickname, name, mode}, info.entryRetry));
          })]), nameField);
      }, startCreate);
      nameField();
    });
  }

  function joinField(spectate, value = '', hint = '粘贴邀请链接或 textdesk join 命令。裸房间号在自己的服务查找。') {
    stopSeatWatch();
    field(spectate ? '仅查看 · 邀请链接' : '加入房间 · 邀请链接', value, 2048, hint, (next) => findRoom(next, spectate));
  }

  function findRoom(value, spectate, nickname) {
    stopSeatWatch();
    perform(async () => {
      let target;
      try { target = inviteTarget(value, ownOrigin ?? localOrigin()); }
      catch (error) { joinField(spectate, value, error.message); return; }
      target.watch = Boolean(spectate || target.watch);
      const link = inviteLink(target);
      const token = storage.members.refresh().passes[link];
      if (token) {
        enter({ ...target, token }, undefined, true);
        return;
      }
      try {
        const entries = outstanding().filter((e) => e.origin === target.origin && e.code === target.code && Boolean(e.data.watch) === target.watch);
        if (entries.length) entryMenu(entries, home, ['重新选择入房身份', () => perform(() => chooseSeat(target, nickname))]);
        else await chooseSeat(target, nickname);
      }
      catch (error) {
        if (error.name === 'AbortError') return;
        const title = error.status === 404 ? '未找到房间 · 核对地址或房间号' : error.message;
        openMenu(title, [['重新查找', () => findRoom(value, spectate, nickname)], ['修改邀请地址', () => joinField(spectate, value)],
          ['返回工作区', home]], () => joinField(spectate, value));
      }
    });
  }

  async function chooseSeat(target, nickname, note = '') {
    stopSeatWatch();
    seatWatch = new AbortController();
    const signal = AbortSignal.any([seatWatch.signal, roomEntry.signal]);
    const { origin, code } = target;
    const path = '/api/rooms/' + code;
    const read = (query, signal) => roomRequest(origin, path + query, {signal, timeoutMs:query ? 28_000 : 8000});
    let room = await read('', signal);
    if (signal.aborted) return;
    let menu, playerField, disconnected = false, playerName = nickname ?? profile.nickname;
    const watchTarget = {origin, code, watch:true};
    const viewer = () => storage.members.refresh().passes[inviteLink(watchTarget)];
    const back = () => joinField(target.watch, inviteLink(target));
    function watch() {
      const token = viewer();
      if (token) enter({...watchTarget, token}, undefined, true);
      else nicknameField(true);
    }
    function hint() {
      if (disconnected) return '正在重新连接以查看空位，昵称会保留。';
      return seatUnavailable(room) ? '可先输入昵称，有空位时会自动提示。' : '按回车参与录入。';
    }
    function choose(index = 0) {
      const reason = seatUnavailable(room);
      menu = openMenu(disconnected ? hint() : reason || note || plain(room.name) + ' · ' + modeNames[room.mode], [
        [reason ? '先填昵称等空位' : '参与录入', () => nicknameField(false)],
        [viewer() ? '继续查看' : '仅查看', watch],
        ['重新查看空位', () => findRoom(inviteLink(target), false, playerName)]
      ], back);
      menu.index = Math.min(index, menu.items.length - 1);
    }
    function nicknameField(asWatcher) {
      const name = asWatcher ? (target.watch ? nickname : undefined) ?? profile.watchNickname ?? '' : playerName;
      const editor = field('显示名称', name, 16, asWatcher ? '仅查看时可留空。' : hint(), (value) => {
        if (!asWatcher && !value.trim()) return tell('请输入显示名称。');
        if (!asWatcher && seatUnavailable(room)) return tell('昵称已保留，有空位后再按回车入座。');
        const data = {nickname:value, watch:asWatcher, requireSeat:!asWatcher, ...(room.entryRetry && {generation:room.entryGeneration})};
        perform(() => submitEntry(prepareEntry(origin, code, data, room.entryRetry)));
      }, () => {
        if (!asWatcher) playerName = editor.value;
        if (target.watch) back(); else choose();
      });
      if (!asWatcher) playerField = editor;
    }
    if (target.watch) return watch();
    choose();
    function redraw() {
      if (view.overlay === menu) choose(menu.index);
      else if (view.overlay === playerField) { playerField.hint = hint(); requestRender(); }
    }
    watchAvailability(room, {read, signal, update(next) {
      const opened = seatUnavailable(room) && !seatUnavailable(next);
      room = next;
      disconnected = false;
      note = '';
      redraw();
      if (opened && (view.overlay === menu || view.overlay === playerField)) tell('有空位了，可以参与录入。');
    }, offline() { disconnected = true; redraw(); }});
  }

  function inviteLink(target) {
    return target.origin + invitePath(target);
  }

  function enter(credentials, nickname, returning = false, confirmed) {
    reset();
    const link = inviteLink(credentials);
    view.invite = link;
    const name = chars(plain(nickname).trim()).slice(0, 16).join('');
    saveProfile((current) => {
      if (!returning) current.passes[link] = credentials.token;
      if (confirmed && current.entries) delete current.entries[confirmed];
      if (!returning || current.passes[link]) current.last = link;
      if (name) current[credentials.watch ? 'watchNickname' : 'nickname'] = name;
    });
    if (returning && profile.passes[link]) credentials = {...credentials, token:profile.passes[link]};

    function leaveRoom(message) {
      saveProfile((current) => expireRoom(current, link, credentials.token));
      home();
      tell(message);
    }

    const connection = new RoomClient(credentials, {
      event(event) {
        if (connection !== client) return;
        if (event.type === 'removed') {
          leaveRoom('你已被主持人移出房间。');
          joinField(credentials.watch, link, '按回车可用原邀请链接重新加入。');
        } else onEvent(event);
      },
      offline() {
        if (connection !== client) return;
        requestRender();
        connection.outbox.pause();
        view.connected = false;
        refreshRoomMenu();
        clearComposition();
        view.typing = null;
        view.drafts.clear();
      },
      expired(status) {
        if (connection !== client) return;
        leaveRoom(status === 404 ? '未找到会话。' : '会话凭据已失效，请重新加入。');
        if (status === 401) findRoom(link, credentials.watch);
      }
    });
    connection.outbox = new EditOutbox({ signal: connection.controller.signal,
      journal: roomEditJournal(storage.roomEdits, credentials.origin, tell),
      send: (fields) => connection.request('edit-batch', fields),
      retrying: () => tell('连接波动，已输入的字会自动补交。'),
      recovered: () => tell('待同步的输入已补交。'),
      resync: (message) => { tell(message); connection.reconnect(); }
    });
    connection.past = (before) => roomRequest(credentials.origin, connection.path + '/history' + (before ? '?before=' + before : ''),
      { token: credentials.token, signal: connection.controller.signal });
    connection.record = roomRecorder(storage.journal, connection.past, (error) => tell('战绩同步失败 · ' + error.message));
    client = connection;
    connection.connect();
  }

  function syncTyping() {
    const state = view.state;
    const round = state?.round;
    const relay = round?.mode === 'relay';
    const turn = relay ? round.active : null;
    const record = relay ? round.turns[turn] : round?.records?.[state.self];
    const eligible = view.connected && state?.phase === 'playing' && record && !record.doneAt &&
      (!relay || record.player === state.self);
    if (!eligible) {
      view.typing = null;
      return;
    }

    const authority = client?.outbox.position ?? state.typing;
    const { position, edit } = authority;
    const mistake = Boolean(authority.mistake || authority.wrong);
    const key = round.id + ':' + turn;
    if (view.typing?.key !== key) {
      if (view.composer?.mode === xiaoheKeyMode) view.composer.reset();
      const target = relay ? round.prompt.lines[turn] : round.prompt.text;
      view.typing = { position, edit, mistake, key, target, round: round.id, turn, skipEnglish:round.prompt.skipEnglish === true };
    } else if (edit !== view.typing.edit || position !== view.typing.position || mistake !== view.typing.mistake) {
      if (view.composer?.mode === xiaoheKeyMode && position !== view.typing.position) clearComposition();
      Object.assign(view.typing, { position, edit, mistake });
    }
  }

  function resultReview(state) {
    const row = state?.phase === 'results' && personalRecord(state);
    return row && (row.mode === 'review' || row.mistakes?.length) ? reviewAfter(history.records(), row) : null;
  }

  function acceptState(state) {
    requestRender();
    const previous = view.state;
    if (previous && state.revision < previous.revision) return;
    const changedRound = previous?.round?.id !== state.round?.id;
    const changedTurn = previous?.round?.active !== state.round?.active;
    const changedPhase = previous?.phase !== state.phase;
    if (changedRound || changedTurn || changedPhase) {
      clearTimeout(draftTimer);
      view.composer?.reset();
      const liveBoard = view.overlay?.kind === 'progress' && !changedRound && state.phase === 'playing';
      const reading = !state.practice && (view.overlay?.scorecard || liveBoard);
      if (!reading || playerTurnStarting(previous, state)) {
        view.scroll = 0;
        view.report = false;
        if (view.overlay?.cancel && previous) view.overlay = null;
      }
    }
    if (changedRound || changedTurn || state.phase === 'results') view.drafts.clear();
    if (previous && (changedPhase && ['playing', 'results'].includes(state.phase) ||
        changedTurn && !changedRound)) ring();
    for (const member of state.members) if (!member.online) view.drafts.delete(member.id);
    for (const id of Object.keys(state.round?.removed ?? {})) view.drafts.delete(id);
    if (!view.connected && previous) tell('会话连接已恢复。');
    const reconnected = !view.connected;
    view.connected = true;
    view.state = state;
    syncComposer();
    if (state.phase === 'lobby' || state.phase === 'results' || reconnected || previous?.host !== state.host ||
        view.overlay?.refreshRoom === chooseKickMember)
      refreshRoomMenu();
    if (changedRound || changedPhase) view.reviewSet = resultReview(state);
    if (!state.practice) {
      if (!previous && client) {
        const link = inviteLink(client);
        saveProfile((current) => {
          if (current.passes[link] !== client.token) return;
          (current.visits ??= {})[link] = {name:state.name, at:Date.now()};
          current.last = link;
        });
      }
      client?.outbox.update(state);
      client?.record(state);
    }
    clockOrigin = state.serverNow - performance.now();
    syncTyping();
  }

  function onEvent(event) {
    requestRender();
    if (event.type === 'state') return acceptState(event.state);
    const state = view.state;
    const round = state?.round;
    if (state?.phase !== 'playing') return;
    if (event.type === 'cheer') {
      view.cheer = plain(event.name) + ' · ' + (reactions[event.kind] ?? '');
      clearTimeout(cheerTimer);
      cheerTimer = setTimeout(() => { view.cheer = ''; requestRender(); }, 2700);
      return;
    }
    if (round.id !== event.round || (round.mode === 'relay' && round.active !== event.turn)) return;
    if (event.type === 'draft' && acceptsDraft(view.drafts.get(event.id), event)) {
      view.drafts.set(event.id, event);
    } else if (event.type === 'progress' && event.revision > state.revision) {
      if (round.mode === 'relay') round.turns[event.turn] = event.record;
      else round.records[event.id] = event.record;
      state.revision = event.revision;
      if (event.typing) { state.typing = event.typing; client.outbox.update(state); }
      if (event.record.doneAt) view.drafts.delete(event.id);
      syncTyping();
    }
  }

  function nextSequence() {
    return sequence = nextInputSequence(Math.max(sequence,view.typing?.edit ?? 0), view.state?.typing, view.drafts.get(view.state?.self));
  }

  function publishDraft(text) {
    const current = view.typing, connection = client;
    if (!current || !view.connected) return;
    if (text && practice?.beginInput()) acceptState(practice.snapshot());
    const event = { round: current.round, turn: current.turn, seq: nextSequence(), text };
    view.drafts.set(view.state.self, event);
    clearTimeout(draftTimer);
    if (!connection) return;
    const transmit = () => {
      if (client !== connection || current !== view.typing) return;
      lastDraftAt = performance.now();
      connection.request('draft', event).catch(() => {});
    };
    const wait = 40 - (performance.now() - lastDraftAt);
    if (!text || wait <= 0) transmit();
    else draftTimer = setTimeout(transmit, wait);
  }

  function clearComposition() {
    clearTimeout(draftTimer);
    if (!view.composer?.code) return;
    view.composer.reset();
    publishDraft('');
  }

  function composeKey(key) {
    const composer = view.composer;
    const current = view.typing;
    if (!current || !composer) return false;
    const previous = composer.draft;
    const word = composer.key(key, current.target, current.position, current.skipEnglish);
    if (word === null) return false;
    if (word) submitInput(word);
    if (composer.draft !== previous) publishDraft(composer.draft);
    return true;
  }

  function submitInput(text) {
    const current = view.typing;
    if (!current || current.position >= chars(current.target).length) return;
    const value = chars(plain(text)).slice(0, maxCommitLength).join('');
    if (!value) return;
    const base = current.position;
    const judge = view.composer?.mode === xiaoheKeyMode ? judgeXiaoheKeys : judgeCommit;
    const judged = judge(current.target, base, value, undefined, current.skipEnglish);
    current.position = judged.position;
    current.mistake = judged.mistake;
    current.edit = nextSequence();
    const edit = { base, text: value, edit: current.edit, seq: sequence };
    view.scroll = 0;
    if (practice) {
      practice.submit([edit], undefined, judge);
      acceptState(practice.snapshot());
    } else {
      client.outbox.add(edit, judged.position, judged.mistake, judged.errors);
    }
  }

  function perform(operation) {
    if (pending) return;
    pending = true;
    Promise.resolve().then(operation).catch((error) => tell(error.message))
      .finally(() => { pending = false; requestRender(); });
  }

  function send(type, fields) {
    view.overlay = null;
    const connection = client;
    if (!view.connected || !connection) return tell('会话连接恢复后可继续操作。');
    actions = actions.then(async () => {
      if (connection !== client) return;
      const { state } = await connection.request(type, fields);
      if (state && connection === client) acceptState(state);
    }).catch((error) => {
      if (connection === client) tell(error.message);
    });
  }

  function toggleSound() {
    const sound = !profile.sound;
    saveProfile((current) => { current.sound = sound; });
    ring();
  }

  function shareText(title, value, cancel, terminalInvite) {
    const clipboard = process.platform === 'darwin' ? [['/usr/bin/pbcopy']] : process.platform === 'win32' ? [['clip.exe']] :
      [...(process.env.WAYLAND_DISPLAY ? [['wl-copy']] : []), ...(process.env.DISPLAY ? [['xclip','-selection','clipboard','-in']] : [])];
    const copied = !process.env.SSH_TTY && !process.env.SSH_CONNECTION && clipboard.some(([command, ...args]) =>
      spawnSync(command, args, {input:value, timeout:1200, stdio:['pipe','ignore','ignore']}).status === 0);
    view.scroll = 0;
    view.overlay = {kind:'text', title:title + (copied ? '已复制' : ''), value, cancel, terminalInvite};
  }

  function copyInvite(cancel = controls) {
    const link = inviteLink(client);
    const commands = terminalInviteCommands(client);
    const showCommands = () => openMenu('发给终端玩家 · 选择对方的环境', [
      ['首次使用 · macOS / Linux', () => shareText('安装并加入命令',commands.posix,showCommands)],
      ['首次使用 · Windows', () => shareText('安装并加入命令',commands.windows,showCommands)],
      ['已安装 textdesk', () => shareText('终端加入命令',commands.installed,showCommands)]
    ], cancel);
    shareText('邀请链接',link,cancel,commands && showCommands);
  }

  function chooseRoomSeat() {
    const seats = view.connected ? Array.from({length:capacity}, (_, seat) => seat)
      .filter((seat) => !view.state.members.some((member) => member.seat === seat)) : [];
    const menu = openMenu(seats.length ? '选择录入位置' : view.connected ? '座位已满，有空位时会自动出现。' : '等待会话重新连接…',
      [...seats.map((seat) => ['第 ' + (seat + 1) + ' 位', () => send('sit', {seat})]), ['返回操作', controls]], controls);
    menu.refreshRoom = chooseRoomSeat;
    menu.backLabel = '返回操作';
    return menu;
  }

  function chooseKickMember() {
    const members = view.connected ? view.state.kickMembers ?? [] : [];
    const back = '返回操作';
    const options = members.map((member) => {
      const label = plain(memberChoiceLabel(member, members));
      const choose = () => openMenu('将「' + label + '」移出房间？', [
        ['取消', chooseKickMember],
        ['确认移出', () => send('kick', {memberId:member.id})]
      ], chooseKickMember);
      return [label, choose, member.id];
    });
    const menu = openMenu(members.length ? '选择要移出的成员' : '暂无可移出的成员',
      [...options, [back, controls]], controls);
    menu.refreshRoom = chooseKickMember;
    menu.backLabel = back;
    return menu;
  }

  function controls() {
    const state = view.state;
    if (!state) {
      openMenu('会话连接', [['返回工作区', home]], () => { view.overlay = null; });
      return;
    }
    const option = [];
    const act = (label, type, fields) => option.push([label, () => send(type, fields)]);
    const close = () => { view.overlay = null; };
    const host = state.self === state.host;
    const self = state.members.find((m) => m.id === state.self);
    const { round } = state;
    const takingBreak = practice && state.phase === 'playing';
    if (takingBreak && practice.pause()) acceptState(practice.snapshot());

    if (practice) {
      if (state.phase === 'playing') option.push(['结束练习', () => confirm('结束练习？', () => {
        close();
        practice.finish();
        acceptState(practice.snapshot());
      })]);
      else option.push(['换一篇材料', () => {
        close();
        practice.start();
        acceptState(practice.snapshot());
      }]);
      option.push(['更换难度', () => chooseDifficulty(startPractice, controls, difficultyOf(state.difficulty))]);
      if (takingBreak) option.push(['当前字怎么打', () => perform(async () => {
        const { readingHint } = await import('./public/reading-hint.js');
        const hint = readingHint(round.prompt.text, state.typing.position, round.prompt.skipEnglish);
        details(hint.title, () => hint.lines, close);
      })]);
      if (takingBreak && practice.record.edit) {
        if (storage.device.readLink()) option.push(['发到我的设备', () => transfers.send(practice.id,controls)]);
        else option.push(['关联设备续练', () => devices(controls)]);
      }
    } else if (state.phase === 'lobby' && view.connected) {
      const seated = state.members.filter((member) => member.seat !== null);
      const ready = allReady(seated);
      if (host && ready) act('开始录入', 'start');
      if (self && self.seat !== null) act(self.ready ? '取消就绪' : '标记就绪', 'ready', { value: !self.ready });
      if (seated.length < capacity && !client.watch) option.push([self?.seat === null ? '加入录入' : '切换位置', chooseRoomSeat]);
      if (self && self.seat !== null) act('切换为仅查看', 'watch');
      if (host) {
        option.push(['更换难度', () => chooseDifficulty((level) => send('difficulty', { difficulty: level }), controls, difficultyOf(state.difficulty))]);
        if (state.inputRule !== undefined) option.push(['录入规则 · ' + inputRuleNames[inputRuleOf(state.inputRule)], () =>
          openMenu('录入规则', Object.entries(inputRuleNames).map(([rule,label]) =>
            [label + (inputRuleOf(view.state.inputRule) === rule ? '（当前）' : ''), () => send('input-rule', {inputRule:rule})]), controls)]);
        act('切换到' + modeNames[state.mode === 'race' ? 'relay' : 'race'],
          'mode', { mode: state.mode === 'race' ? 'relay' : 'race' });
        if (seated.some((member) => !member.online && member.id !== state.self)) act('移除离线成员', 'release-offline');
      }
    } else if (!practice && state.phase === 'playing' && view.connected) {
      option.push(['查看成员进度', () => {
        view.scroll = 0;
        view.overlay = { kind: 'progress', cancel() { view.scroll = 0; close(); } };
      }]);
      if (round.mode === 'race' && !round.roster.includes(state.self)) {
        option.push(['切换查看成员', () => openMenu('选择要查看的成员', round.roster.map((id) => {
          const member = roundMember(state, id);
          return [plain(member?.name), () => { view.selected = id; view.scroll = 0; close(); }];
        }), controls)]);
      }
      for (const [kind, label] of Object.entries(reactions)) act(label, 'cheer', { kind });
      if (host && round.mode === 'relay') option.push(['跳过当前段', () => confirm('跳过当前段？',
        () => send('skip', { round: round.id, turn: round.active }))]);
      if (host) option.push(['结束录入', () => confirm('结束录入？', () => send('end-round', { round: round.id }))]);
    } else if (!practice && state.phase === 'results' && view.connected) {
      const next = nextRoundReady(state);
      if (next?.canStart) act('开始下一局', 'start-next', {round:round.id});
      if (next?.canVote) act(next.label, 'next-ready', {round:round.id,value:!next.signed});
      if (host) act(next ? '返回大厅' : '新建录入批次', 'rematch', {round:round.id});
    }
    if (!practice && view.connected && state.kickMembers?.length) option.push(['移出成员', chooseKickMember]);
    if (state.phase === 'results') {
      if (state.reopenLobby === 'open' && view.connected) act('重开原房大厅', 'reopen-lobby', {round:round.id});
      const row = personalRecord(state);
      if (row) option.push(['我的本局战绩', () => history.record(row, controls)]);
      if (row?.mode === 'review') {
        const set = reviewAfter(history.records(), row);
        const next = reviewNextLabel(set);
        if (next) option.unshift([next, () => startReview(row.difficulty,row.reviewSource)]);
        else if (set.original?.length) option.unshift(['重练一组原句', () => startReview(row.difficulty, row.reviewSource, {again:true})]);
        if (set.source) option.push(['回看原局战绩', () => history.record(set.source, controls)]);
        else if (!row.reviewSource) option.push(['回错字本挑字', () => history.book(controls, row.difficulty)]);
      }
      if (row?.mistakes?.length) option.push([row.mode === 'review' ? '复练本轮错字' : '复练本局错字', () => startReview(row.difficulty,row.id)]);
    }
    if (state.phase === 'results') option.push(['简洁视图', () => { view.report = true; view.scroll = 0; close(); }]);
    if (client) {
      if (client.watch) {
        const playerLink = inviteLink({origin:client.origin, code:client.code});
        const hasPlayer = Boolean(storage.members.refresh().passes[playerLink]);
        if (hasPlayer || state.phase === 'lobby') option.push([hasPlayer ? '恢复录入身份' : '加入录入', () => findRoom(playerLink, false)]);
      }
      if (state.historyLast !== undefined) {
        const read = client.past;
        option.push(['房间往期', () => history.past(async (before) =>
          recoverPastPage(await read(before),state.self,storage.journal,(error) => tell(error.message)), controls, state.self)]);
      }
      option.push(['查看或复制邀请链接', copyInvite]);
    }
    const sources = readingSources(round?.prompt);
    if (sources.length) {
      const current = state.phase === 'playing' && round.mode === 'relay' && sources[Math.floor(round.active / 4)];
      option.push(['本题来源' + (current ? ' · ' + current.title : ''), () =>
        details('本题来源', () => [readingCredit, 'CC BY-SA 4.0', readingLicense, '',
          ...sources.flatMap(({title, url}) => [title, url])], controls)]);
    }
    if (state.phase === 'results') option.push(['我的战绩', () => history.personal(controls)]);
    if (state.practice || activeInputMode() !== xiaoheKeyMode) {
      option.push(['输入方式 · ' + practiceInputs[activeInputMode()], () => chooseInput(close)]);
    }
    option.push([profile.sound ? '关闭提示音' : '开启提示音', () => { toggleSound(); controls(); }],
      ['返回工作区', home]);
    const live = !practice && ['lobby','results'].includes(state.phase);
    if (live) option.push(['收起操作', close]);
    const menu = openMenu(takingBreak ? '操作 · 单练已暂停，Esc 返回后输入续计时' : '操作', option, close);
    if (live) { menu.refreshRoom = controls; menu.backLabel = '收起操作'; }
    return menu;
  }

  function confirm(title, yes) {
    openMenu(title, [['继续录入', controls], ['确认', yes]], controls);
  }

  function onKey(type, value) {
    if (type === 'exit') return exit();
    if (type === 'redraw') {
      lastFrame = null;
      return render();
    }
    if (pending) return;
    const overlay = view.overlay;
    if (!overlay && !view.report && view.connected && view.state?.phase === 'results') {
      const next = nextRoundReady(view.state);
      if (next?.canVote && type === 'text' && value.toLowerCase() === 'n') {
        send('next-ready',{round:view.state.round.id,value:!next.signed}); return render();
      }
      if (next?.canStart && type === 'enter') { send('start-next',{round:view.state.round.id}); return render(); }
    }
    if (type === 'text' && value.toLowerCase() === 't' && overlay?.terminalInvite) { overlay.terminalInvite(); return render(); }
    if (type === 'text' && value.toLowerCase() === 'p' && overlay?.performance) { overlay.performance(); return render(); }
    if (type === 'text' && value.toLowerCase() === 'm' && !overlay && !view.report && view.state?.phase === 'results') {
      const row = personalRecord(view.state);
      if (row) history.record(row, () => { view.overlay = null; view.scroll = 0; });
      return render();
    }
    if (type === 'text' && value.toLowerCase() === 'r' && overlay?.review) { overlay.review.run(); return render(); }
    if (type === 'text' && value.toLowerCase() === 'r' && !overlay && !view.report &&
        (view.reviewSet?.pending.length || view.reviewSet?.original?.length)) {
      startReview(view.state.difficulty, view.reviewSet.source?.id, {again:!view.reviewSet.pending.length}); return render();
    }
    if (!overlay && view.state?.phase === 'lobby') {
      if (type === 'text' && value.toLowerCase() === 'i' && client) {
        copyInvite(() => { view.overlay = null; view.scroll = 0; });
        return render();
      }
      if (type === 'enter' && view.connected) {
        const action = lobbyAction(view.state);
        if (action) send(action, action === 'ready' ? {value:true} : {});
        return render();
      }
    }
    const composeControl = { escape:'Escape', backspace:'Backspace', enter:'Enter', pageUp:'PageUp', pageDown:'PageDown' }[type];
    if (!overlay && composeControl && composeKey(composeControl)) return render();
    if (type === 'menu' || type === 'escape') {
      if (type === 'menu' && !overlay && !practice) clearComposition();
      if (overlay?.cancel) overlay.cancel();
      else if (view.report) view.report = false;
      else if (!overlay && type === 'menu') controls();
      return render();
    }

    const amount = { up: -1, down: 1, pageUp: -8, pageDown: 8 }[type];
    if (amount && (!overlay || ['progress', 'details', 'text'].includes(overlay.kind))) {
      view.scroll = Math.max(0, Math.min(maxScroll ?? 0, view.scroll + amount));
    } else if (overlay?.kind === 'field') {
      if (type === 'text' || type === 'paste') {
        overlay.value = chars(overlay.value + plain(value)).slice(0, overlay.limit).join('');
      } else if (type === 'backspace') overlay.value = chars(overlay.value).slice(0, -1).join('');
      else if (type === 'clear') overlay.value = '';
      else if (type === 'enter') overlay.submit(overlay.value.trim());
    } else if (overlay?.kind === 'menu') {
      if (type === 'enter') overlay.items[overlay.index]?.select();
      if (type === 'text') overlay.items.find((item) => item.key === value.toLowerCase())?.select();
      if (type === 'up' || type === 'down') {
        overlay.notice = '';
        const direction = type === 'up' ? -1 : 1;
        overlay.index = (overlay.index + overlay.items.length + direction) % overlay.items.length;
      }
    } else if (!overlay) {
      if (type === 'paste' && view.typing) tell('此录入区仅接受键盘输入。');
      else if (type === 'text' && view.composer?.mode === xiaoheKeyMode && view.typing) {
        for (const key of chars(value)) composeKey(key);
      }
      else if (type === 'text' && view.composer && view.typing) {
        // Native IMEs may still commit an entire Chinese word in one terminal event.
        for (const part of value.match(/[a-zü'0-9 =-]+|[^a-zü'0-9 =-]+/giu) ?? []) {
          if (!/^[a-zü'0-9 =-]/i.test(part)) { clearComposition(); submitInput(part); }
          else for (const key of part) if (!composeKey(key)) submitInput(key);
        }
      } else if (type === 'text') submitInput(value);
    }
    render();
  }

  let exitNote = '';
  function exit() {
    practice?.pause();
    if (practice?.phase === 'playing' && (practice.record.edit || practice.elapsedMs)) {
      try {
        const saved = storage.journal.practiceHead(practice.id);
        if (saved?.status) exitNote = '这局已结算。查看战绩　' + storage.command + ' result ' + practice.id;
        else if (saved) exitNote = '本机存档《' + plain(saved.prompt.title) + '》　' + saved.record.position + '/' +
          chars(saved.prompt.text).length + ' 字符，差错 ' + saved.record.errors + '\n继续这局　' + storage.command + ' resume ' + saved.id;
        else exitNote = '未找到这局的本机存档，请检查磁盘可用空间。';
      } catch { exitNote = '无法读取本机存档，请检查磁盘是否可用。'; }
    }
    roomEntry.abort();
    practiceWatch?.close();
    client?.close();
    stopReading();
    clearTimeout(renderTimer);
    input.pause();
    process.exit(0);
  }

  input.setRawMode(true);
  process.once('exit', () => {
    try { input.setRawMode(wasRaw); } catch { /* The terminal may already have closed. */ }
    try { writeSync(output.fd, '\x1b[0m\x1b[?2004l\x1b[?1049l\x1b[?25h' + (exitNote ? exitNote + '\n' : '')); } catch { /* The terminal may already have closed. */ }
  });
  const stopReading = readTerminal(input, onKey);
  process.once('SIGINT', exit);
  process.once('SIGTERM', exit);
  output.on('resize', () => { lastFrame = null; render(); });
  output.write('\x1b[?1049h\x1b[2J\x1b[?2004h');
  if (command === 'review') {
    home();
    if (reviewId) {
      const [row] = storage.journal.rows([reviewId]);
      startReview(row?.difficulty, row?.mode === 'review' ? row.reviewSource : reviewId, {char:reviewChar});
    } else startReview(argument, null, {char:reviewChar});
  }
  else if (command === 'history') history.personal(home, historyFilter);
  else if (command === 'rooms') recentMenu();
  else if (command === 'resume') resumeRun(argument);
  else if (command === 'pickup') {
    home();
    if (argument && !receiptId(argument)) tell('请输入有效的单练编号。');
    else transfers.open(home,true,argument && receiptId(argument));
  }
  else if (command === 'practice') startPractice(difficultyOf(argument));
  else if (command === 'join' && argument) { home(); findRoom(argument, watch); }
  else if (command === 'join') joinField(watch);
  else if (command === 'create') startCreate();
  else home();
  render();
}

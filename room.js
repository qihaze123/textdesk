import { randomBytes, randomUUID } from 'node:crypto';
import { drawPrompt } from './public/prompts.js';
import { memberResult, mergeMistakes, noteMistake } from './public/review.js';
import { decorateRanking } from './public/awards.js';
import { acceptsDraft, chars, correctCount, judgeCommit, judgeEdit, maxCommitLength, playerTiming, speed } from './public/rules.js';
import { capacity, difficultyNames, difficultyOf, inputRuleNames, inputRuleOf, modeNames, reactions, xiaoheKeyMode } from './public/session-labels.js';
import { judgeXiaoheKeys } from './public/xiaohe-keys.js';

export { capacity, modeNames, reactions };
const maxMembers = 32;
const raceLimit = 5 * 60_000;
const relayLimit = 15 * 60_000;
const hostGrace = 45_000;

export class GameError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

function nameOf(value, fallback, limit) {
  return typeof value === 'string'
    ? chars(value.replace(/[\p{Cc}\p{Cf}]+/gu, '').trim()).slice(0, limit).join('') || fallback
    : fallback;
}

function startRecord() {
  return { position: 0, wrong: '', errors: 0, doneAt: null, order: null, edit: 0 };
}

function typingState({ position, wrong, mistake, edit, writer }, draftSeq) {
  return { position, wrong, mistake: Boolean(mistake || wrong), edit, ...(writer && {writer}), ...(draftSeq > edit && {draftSeq}) };
}

function progressRecord({ wrong, mistake, mistakes, edit, writer, ...record }) {
  return record;
}

function bySeat(a, b) {
  return a.seat - b.seat;
}

function retireEntry(ledger, member) {
  if (!member.entryRequest) return ledger;
  // Unconfirmed retries can only claim a new identity in their own generation.
  const generation = ledger?.generation ?? 0;
  const retired = [...(ledger?.retired ?? []), member.entryRequest];
  return retired.length >= 64 ? {generation:generation + 1, retired:[]} : {generation, retired};
}

export class Room {
  constructor(data, save, loaded = false, selectPrompt) {
    this.data = data;
    this.save = save;
    this.selectPrompt = selectPrompt ?? ((mode, count, difficulty) => drawPrompt(this.data.promptRotation, mode, count, difficulty));
    this.clients = new Map();
    this.entryListeners = new Set();
    this.drafts = new Map();
    this.lastReaction = new Map();
    if (loaded) {
      for (const member of data.members) member.offlineAt = Date.now();
      if (this.advance(Date.now())) {
        this.changed();
        return;
      }
    }
    this.schedule();
  }

  static create(code, input, save, selectPrompt, request) {
    const room = new Room({
      code, name: nameOf(input.name, '文本录入协作', 24),
      mode: Object.hasOwn(modeNames, input.mode) ? input.mode : 'race',
      difficulty: difficultyOf(input.difficulty),
      phase: 'lobby', members: [], host: null, round: null, used: [],
      number: 0, revision: 0, updatedAt: Date.now(), ...(request && {creationRequest:request})
    }, save, false, selectPrompt);
    const member = room.add(input.nickname, false, true, request);
    return { room, member };
  }

  get seated() {
    return this.data.members.filter((member) => member.seat !== null).sort(bySeat);
  }

  get hostMember() {
    return this.data.members.find((member) => member.id === this.data.host);
  }

  online(id) {
    return Boolean(this.clients.get(id)?.size);
  }

  find(token) {
    return this.data.members.find((member) => member.token === token);
  }

  add(nickname, watch, first = false, request) {
    const previous = this.data;
    let members = previous.members;
    let entryLedger = previous.entryLedger;
    if (!first && members.length >= maxMembers) {
      const disposable = members.find((m) => m.id !== previous.host && m.seat === null &&
        !this.online(m.id) && m.offlineAt + 60_000 < Date.now());
      if (!disposable) throw new GameError('会话已达到成员上限。', 409);
      members = members.filter((m) => m !== disposable);
      entryLedger = retireEntry(entryLedger, disposable);
    }
    const open = this.openSeat();
    const seat = !watch && this.data.phase === 'lobby' ? open : null;
    const member = {
      id: randomUUID(), token: randomBytes(32).toString('base64url'),
      name: nameOf(nickname, seat === null ? '查看成员' : '录入成员', 16),
      seat, ready: false, offlineAt: Date.now(), ...(request && {entryRequest:request, enteredAsViewer:watch})
    };
    this.data = { ...previous, members:[...members, member], host:first ? member.id : previous.host, ...(entryLedger && {entryLedger}) };
    try { this.changed(undefined, true); }
    catch (error) { this.data = previous; throw error; }
    return member;
  }

  openSeat() {
    return Array.from({ length: capacity }, (_, i) => i)
      .find((i) => !this.seated.some((m) => m.seat === i)) ?? null;
  }

  lobbyReopenAt() {
    if (this.data.phase !== 'results') return null;
    let last = this.data.round.finishedAt ?? 0;
    for (const member of this.data.members) {
      if (member.seat === null && member.id !== this.data.host) continue;
      if (!member.offlineAt || this.online(member.id)) return null;
      last = Math.max(last, member.offlineAt);
    }
    return last + hostGrace;
  }

  entryInfo() {
    const {code, name, mode, phase} = this.data;
    const difficulty = difficultyOf(this.data.difficulty);
    const occupied = this.data.members.reduce((n, m) => n + Number(m.seat !== null), 0);
    const entryGeneration = this.data.entryLedger?.generation ?? 0;
    const mayReopen = this.lobbyReopenAt() !== null;
    return {code, name, mode, phase, difficulty, occupied, entryRetry:true, entryGeneration, ...(mayReopen && {mayReopen}),
      availability:[phase, occupied, mode, difficulty, entryGeneration].join('.') + (mayReopen ? '.reopen' : '')};
  }

  connect(member, write) {
    this.requireMember(member);
    const listeners = this.clients.get(member.id) ?? new Set();
    listeners.add(write);
    this.clients.set(member.id, listeners);
    member.offlineAt = 0;
    this.advance(Date.now());
    this.changed();
    for (const [id, draft] of this.drafts) {
      if (draft.text) write({ type: 'draft', id, ...draft, round: this.data.round.id });
    }
    return () => {
      if (this.clients.get(member.id) !== listeners) return;
      listeners.delete(write);
      if (listeners.size) return;
      this.clients.delete(member.id);
      member.offlineAt = Date.now();
      if (this.data.phase === 'lobby') member.ready = false;
      this.clearDraft(member.id);
      this.changed();
    };
  }

  emit(event) {
    for (const listeners of this.clients.values()) {
      for (const write of listeners) write(event);
    }
  }

  storageStatus(pending) {
    if (Boolean(this.storagePending) === pending) return;
    this.storagePending = pending;
    for (const [id, listeners] of this.clients) {
      const member = this.data.members.find((entry) => entry.id === id);
      if (member) for (const write of listeners) write({ type:'state', state:this.snapshot(member) });
    }
  }

  changed(progress, required = false) {
    this.persistChanges(Boolean(progress), required);
    this.broadcastChanges(progress);
  }

  persistChanges(deferred, required) {
    this.data.updatedAt = Date.now();
    this.data.revision = (this.data.revision ?? 0) + 1;
    this.save(this.data, deferred, required);
  }

  broadcastChanges(progress) {
    if (!progress) {
      const at = this.lobbyReopenAt();
      this.reopenLobby = at === null ? null : this.data.updatedAt < at ? 'waiting' : 'open';
    }
    for (const [id, listeners] of this.clients) {
      const member = this.data.members.find((entry) => entry.id === id);
      const event = progress
        ? { ...progress.event, revision: this.data.revision, ...(id === progress.event.id && { typing: progress.typing }) }
        : { type: 'state', state: this.snapshot(member) };
      for (const write of listeners) write(event);
    }
    if (!progress) {
      if (this.entryListeners.size) {
        const entry = this.entryInfo();
        for (const notify of this.entryListeners) notify(entry);
      }
      this.schedule();
    }
  }

  schedule() {
    clearTimeout(this.timer);
    const { phase, round } = this.data;
    const at = [phase === 'countdown' ? round.startAt : Infinity,
      phase === 'playing' ? round.endAt : Infinity];
    const host = this.hostMember;
    if (host?.offlineAt && this.seated.some((m) => this.online(m.id))) {
      at.push(host.offlineAt + hostGrace);
    }
    const reopenAt = this.clients.size && this.reopenLobby === 'waiting' ? this.lobbyReopenAt() : null;
    if (reopenAt !== null) at.push(reopenAt);
    const next = Math.min(...at);
    if (Number.isFinite(next)) {
      this.timer = setTimeout(() => {
        const now = Date.now();
        if (this.advance(now) || reopenAt !== null && now >= reopenAt) this.changed();
        else this.schedule();
      }, Math.max(1, next - Date.now()));
      this.timer.unref();
    }
  }

  advance(now) {
    const { phase, round } = this.data;
    const host = this.hostMember;
    let changed = false;
    if (!host || host.offlineAt && now >= host.offlineAt + hostGrace) {
      const nextHost = this.seated.find((m) => this.online(m.id));
      if (nextHost) {
        this.data.host = nextHost.id;
        changed = true;
      }
    }
    if (phase === 'countdown' && now >= round.startAt) {
      this.data.phase = 'playing';
      changed = true;
    }
    if (this.data.phase === 'playing' && now >= round.endAt) {
      this.finishIncomplete(round.endAt, 'timeout');
      changed = true;
    }
    return changed;
  }

  snapshot(member) {
    const { code, name, phase, mode, host, round, number, difficulty } = this.data;
    const own = round?.mode === 'relay' ? round.turns[round.active] : round?.records[member.id];
    const identities = this.data.members
      .map(({ id, name, seat, ready }) => ({ id, name, seat, ready, online: this.online(id) }));
    const members = identities.filter((m) => m.seat !== null || m.online);
    let publicRound = null;
    if (round) {
      const { records, turns, ...fields } = round;
      publicRound = {
        ...fields, result: memberResult(round.result, member.id), difficulty: difficultyOf(round.difficulty),
        records: records && Object.fromEntries(Object.entries(records)
          .map(([id, record]) => [id, progressRecord(record)])),
        turns: turns?.map(progressRecord)
      };
    }
    return {
      code, name, phase, mode, difficulty: difficultyOf(difficulty), inputRule:inputRuleOf(this.data.inputRule),
      host, members, number, revision: this.data.revision, round: publicRound,
      ...(member.id === host && {kickMembers:identities.filter((m) => m.id !== host)}),
      ...(phase === 'results' && {nextReady:[...(this.data.nextReady ?? [])]}),
      ...(this.reopenLobby && phase === 'results' && {reopenLobby:this.reopenLobby}),
      historyLast: this.data.historyLast ?? 0, ...(this.storagePending && {storagePending:true}), self: member.id, serverNow: Date.now(),
      typing: own && (!own.player || own.player === member.id)
        ? typingState(own, phase === 'playing' ? this.drafts.get(member.id)?.seq : undefined) : null
    };
  }

  requireHost(member) {
    if (member.id !== this.data.host) throw new GameError('只有主持人可以操作。', 403);
  }

  requireMember(member) {
    if (!this.data.members.includes(member)) throw new GameError('会话凭据已失效，请重新加入。', 401);
  }

  kick(actor, id, now) {
    this.requireHost(actor);
    if (id === actor.id) throw new GameError('主持人不能移出自己。');
    const member = this.data.members.find((entry) => entry.id === id);
    if (!member) throw new GameError('该成员已离开房间。');
    const previous = this.data;
    const previousDrafts = this.drafts;
    const entryLedger = retireEntry(previous.entryLedger, member);
    this.data = { ...previous, members:previous.members.filter((entry) => entry !== member),
      ...(entryLedger && {entryLedger}),
      ...(previous.nextReady && {nextReady:previous.nextReady.filter((entry) => entry !== id)}) };
    this.drafts = new Map(previousDrafts);
    this.drafts.delete(id);
    try {
      if (['countdown', 'playing'].includes(previous.phase) && previous.round.roster.includes(id)) {
        const round = this.data.round = structuredClone(previous.round);
        (round.removed ??= {})[id] = { id, name:member.name, seat:member.seat, at:now };
        if (round.mode === 'relay') {
          for (const turn of round.turns) {
            if (turn.player === id && turn.status === 'waiting') turn.status = 'skipped';
          }
          if (round.turns[round.active].player === id) this.endTurn('skipped', now);
        } else if (this.raceComplete()) this.finish(now);
      }
      this.persistChanges(false, true);
    } catch (error) {
      this.data = previous;
      this.drafts = previousDrafts;
      throw error;
    }
    const listeners = this.clients.get(id);
    this.clients.delete(id);
    this.lastReaction.delete(id);
    for (const write of listeners ?? []) write({ type:'removed' });
    this.broadcastChanges();
  }

  requirePhase(phase) {
    if (this.data.phase !== phase) throw new GameError('会话状态已更新。');
  }

  start(now) {
    const previous = this.data;
    const fromResults = previous.phase === 'results';
    const roster = this.seated;
    if (roster.length < 2 || roster.some(({ ready, id }) => !this.online(id) || !(fromResults ? previous.nextReady?.includes(id) : ready))) {
      throw new GameError('至少需要两位录入成员，且所有成员均在线并就绪。');
    }
    if (fromResults) this.keepLastResult();
    const { mode, used = [] } = previous;
    const difficulty = difficultyOf(previous.difficulty);
    const { prompt, rotation } = this.selectPrompt(mode, roster.length, difficulty);
    const startAt = now + 3000;
    const round = {
      id: randomUUID(), mode, difficulty, inputRule:inputRuleOf(previous.inputRule),
      prompt:{...prompt, skipEnglish:true}, roster: roster.map(({ id }) => id),
      startAt, endAt: startAt + (mode === 'race' ? raceLimit : relayLimit),
      finishedAt: null, active: 0, finishOrder: 0, result: null
    };
    if (mode === 'race') {
      round.records = Object.fromEntries(roster.map(({ id }) => [id, startRecord()]));
    } else {
      round.turns = prompt.lines.map((_, index) => ({
        ...startRecord(), player: roster[index % roster.length].id,
        startAt: index === 0 ? startAt : null, status: 'waiting'
      }));
      round.turns[0].status = 'active';
    }
    this.data = { ...previous, round, promptRotation: rotation,
      used: [...used.slice(-75), prompt.id], number: previous.number + 1, phase: 'countdown' };
    delete this.data.nextReady;
    try { this.changed(undefined, true); }
    catch (error) { this.data = previous; throw error; }
    this.drafts.clear();
    this.lastReaction.clear();
  }

  keepLastResult() {
    if (this.data.historyLast !== this.data.number) this.save(this.data, false, true);
  }

  typingFor(member, command) {
    const { phase, round } = this.data;
    if (phase !== 'playing' || round.id !== command.round) return null;
    if (round.mode === 'race') {
      const record = round.records[member.id];
      return record && !record.doneAt ? { record, text: round.prompt.text } : null;
    }
    if (command.turn !== round.active) return null;
    const record = round.turns[round.active];
    return record?.player === member.id ? { record, text: round.prompt.lines[round.active] } : null;
  }

  doEdits(member, command, edits, now) {
    const typing = this.typingFor(member, command);
    if (!typing) throw new GameError('当前不能输入。');
    if (!Array.isArray(edits) || !edits.length || edits.length > 16) {
      throw new GameError('这段输入无法提交。', 400);
    }
    const { record, text } = typing;
    const skipEnglish = this.data.round.prompt.skipEnglish === true;
    const next = { ...record };
    const length = chars(text).length;
    const retry = command.retry === true;
    const judge = this.data.round.inputRule === xiaoheKeyMode ? judgeXiaoheKeys : retry ? judgeCommit : null;
    const recordMistake = (glyphs, index) => { next.mistakes = noteMistake(next.mistakes, glyphs, index); };
    let draftSequence;
    for (const edit of edits) {
      if (!edit || !Number.isSafeInteger(edit.edit) || edit.edit < 1 ||
          typeof edit.text !== 'string' || chars(edit.text).length > maxCommitLength ||
          (edit.writer !== undefined && (typeof edit.writer !== 'string' || !/^[a-f0-9]{16}$/.test(edit.writer))) ||
          /[\p{Cc}\p{Cf}]/u.test(edit.text)) {
        throw new GameError('这段输入无法提交。', 400);
      }
      if (retry && edit.edit === next.edit && edit.writer && next.writer && edit.writer !== next.writer) {
        throw new GameError('另一处输入已更新，请按当前进度继续。');
      }
      if (edit.edit <= next.edit || (retry && !edit.text)) continue;
      if (retry && edit.parent !== undefined && (edit.parent !== next.edit ||
          (next.writer && edit.parentWriter && next.writer !== edit.parentWriter))) throw new GameError('另一处输入已更新，请按当前进度继续。');
      if (edit.base !== next.position) throw new GameError('输入进度已更新，请继续。');
      // Older clients still send the entire editable suffix.
      const judged = judge ? judge(text, next.position, edit.text, recordMistake, skipEnglish) :
        judgeEdit(text, next.position, next.wrong, edit.text, recordMistake, skipEnglish);
      next.position = judged.position;
      next.wrong = judged.wrong ?? '';
      next.mistake = judged.mistake ?? false;
      next.errors += judged.errors;
      next.edit = edit.edit;
      next.writer = edit.writer;
      draftSequence = edit.seq;
      if (next.position === length) break;
    }
    if (next.edit === record.edit) return null;
    Object.assign(record, next);
    const { round } = this.data;
    this.clearSubmittedDraft(member.id, draftSequence, command.turn);
    if (record.position === length) {
      if (round.mode === 'race') {
        record.doneAt = now;
        record.order = ++round.finishOrder;
        this.drafts.delete(member.id);
        if (this.raceComplete()) this.finish(now);
      } else this.endTurn('done', now);
    }
    return {
      event: { type: 'progress', round: round.id, turn: command.turn ?? null, id: member.id, record: progressRecord(record) },
      typing: typingState(record,this.drafts.get(member.id)?.seq)
    };
  }

  clearSubmittedDraft(id, seq, turn) {
    // Retain a newer composition that arrived while this submission was in flight.
    const previous = this.drafts.get(id);
    if (previous?.text) this.setDraft(id, '', seq, turn);
    else if (Number.isSafeInteger(seq) && (!previous || previous.seq < seq)) {
      this.drafts.set(id, { text: '', seq, turn });
    }
  }

  raceComplete() {
    const { round } = this.data;
    return round.roster.every((id) => round.records[id].doneAt !== null || round.removed?.[id]);
  }

  endTurn(status, now) {
    const { round } = this.data;
    const turn = round.turns[round.active];
    this.clearDraft(turn.player);
    this.drafts.delete(turn.player);
    turn.status = status;
    turn.doneAt = now;
    if (now < turn.startAt) turn.startAt = null;
    const nextIndex = round.turns.findIndex((entry) => entry.status === 'waiting');
    if (nextIndex !== -1) {
      round.active = nextIndex;
      const next = round.turns[nextIndex];
      next.startAt = Math.max(round.startAt, now);
      next.status = 'active';
    } else this.finish(now);
  }

  setDraft(id, text, seq, turn) {
    const previous = this.drafts.get(id);
    const draft = { text, seq, turn };
    if (!acceptsDraft(previous, draft)) return;
    this.drafts.set(id, draft);
    this.emit({ type: 'draft', id, ...draft, round: this.data.round?.id });
  }

  clearDraft(id) {
    const previous = this.drafts.get(id);
    if (previous?.text) this.setDraft(id, '', previous.seq, previous.turn);
  }

  finishIncomplete(now, reason) {
    const { round } = this.data;
    if (round.mode === 'relay') {
      for (const turn of round.turns.slice(round.active)) {
        if (turn.status === 'skipped') continue;
        turn.status = 'unfinished';
        if (turn.startAt !== null) turn.doneAt = now;
      }
    }
    this.finish(now, reason);
  }

  finish(now, reason = 'completed') {
    const { round } = this.data;
    round.finishReason = reason;
    round.finishedAt = now;
    this.data.phase = 'results';
    this.data.nextReady = [];
    this.drafts.clear();
    round.result = this.buildResult(round, now);
  }

  buildResult(round, now) {
    const skipEnglish = round.prompt.skipEnglish === true;
    const raceTotal = round.mode === 'race' ? correctCount(round.prompt.text, Infinity, skipEnglish) : 0;
    const rows = round.roster.map((id) => {
      const removed = round.removed?.[id];
      const player = removed ?? this.data.members.find((member) => member.id === id);
      const base = { id, name: player.name, seat: player.seat };
      if (round.mode === 'race') {
        const record = round.records[id];
        const elapsed = (record.doneAt ?? removed?.at ?? now) - round.startAt;
        const ms = Math.max(removed ? 0 : 1, elapsed);
        const count = correctCount(round.prompt.text, record.position, skipEnglish);
        return { ...base, ms, count, total: raceTotal, value: speed(count, ms), errors: record.errors,
          ...(record.mistakes?.length && { mistakes: record.mistakes }), full: record.doneAt !== null, finishedAt: record.doneAt, order: record.order };
      }
      const turns = round.turns.flatMap((turn, index) => {
        if (turn.player !== id) return [];
        const ms = turn.startAt !== null && turn.doneAt !== null ? Math.max(1, turn.doneAt - turn.startAt) : null;
        const line = round.prompt.lines[index];
        const count = correctCount(line, turn.position, skipEnglish);
        return [{ index, status: turn.status, ms, count, total: correctCount(line, Infinity, skipEnglish), value: speed(count, ms), errors: turn.errors }];
      });
      const mistakes = mergeMistakes(round.turns.filter((turn) => turn.player === id).map((turn) => turn.mistakes));
      const full = turns.every((turn) => turn.status === 'done');
      const timing = playerTiming({turns});
      return { ...base, ...timing, turns, full, ...(mistakes.length && { mistakes }),
        total: turns.reduce((sum, turn) => sum + turn.total, 0),
        progress: timing.count,
        errors: turns.reduce((acc, turn) => acc + turn.errors, 0),
        finishedAt: full ? round.turns[turns.at(-1).index].doneAt : null,
        order: full ? turns.at(-1).index : null };
    });
    const full = rows.filter((row) => row.full).sort((a, b) => round.mode === 'race'
      ? a.finishedAt - b.finishedAt || a.order - b.order
      : b.value - a.value || a.errors - b.errors || a.seat - b.seat);
    const ranking = [
      ...full.map((row, index) => ({ ...row, place: index + 1 })),
      ...rows.filter((row) => !row.full).sort((a, b) =>
        (b.progress ?? b.count) / b.total - (a.progress ?? a.count) / a.total || a.seat - b.seat)
    ];
    const awards = decorateRanking(ranking, round);
    return { ranking, awards, ms: Math.max(0, now - round.startAt) };
  }

  command(member, command, now = Date.now()) {
    this.requireMember(member);
    if (command.type === 'sync') return;
    if (this.advance(now)) this.changed();
    const { type } = command;
    const { phase, round } = this.data;
    switch (type) {
      case 'kick': return this.kick(member, command.memberId, now);
      case 'sit': {
        this.requirePhase('lobby');
        const slot = command.seat;
        if (!Number.isInteger(slot) || slot < 0 || slot >= capacity ||
            this.seated.some((m) => m.seat === slot && m.id !== member.id)) {
          throw new GameError('该位置已被占用。');
        }
        if (member.seat === slot) return;
        if (member.seat === null) member.ready = false;
        member.seat = slot;
        break;
      }
      case 'watch':
        this.requirePhase('lobby');
        member.seat = null;
        member.ready = false;
        break;
      case 'release-offline':
        this.requirePhase('lobby');
        this.requireHost(member);
        for (const player of this.seated) {
          if (player !== member && !this.online(player.id)) {
            player.seat = null;
            player.ready = false;
          }
        }
        break;
      case 'ready':
        this.requirePhase('lobby');
        if (member.seat === null) throw new GameError('请先加入录入。');
        member.ready = Boolean(command.value);
        break;
      case 'mode':
        this.requirePhase('lobby');
        this.requireHost(member);
        if (!Object.hasOwn(modeNames, command.mode)) throw new GameError('无效的录入方式。', 400);
        if (this.data.mode !== command.mode) {
          this.data.mode = command.mode;
          for (const player of this.seated) player.ready = false;
        }
        break;
      case 'difficulty':
        this.requirePhase('lobby');
        this.requireHost(member);
        if (!Object.hasOwn(difficultyNames, command.difficulty)) throw new GameError('无效的录入难度。', 400);
        if (difficultyOf(this.data.difficulty) === command.difficulty) return;
        this.data.difficulty = command.difficulty;
        for (const player of this.seated) player.ready = false;
        break;
      case 'input-rule':
        this.requirePhase('lobby');
        this.requireHost(member);
        if (!Object.hasOwn(inputRuleNames, command.inputRule)) throw new GameError('无效的录入规则。', 400);
        if (inputRuleOf(this.data.inputRule) === command.inputRule) return;
        this.data.inputRule = command.inputRule;
        for (const player of this.seated) player.ready = false;
        break;
      case 'next-ready': {
        this.requirePhase('results');
        if (command.round !== round.id) throw new GameError('这一局已结束，请查看当前成绩或大厅。');
        if (member.seat === null || !this.online(member.id) || !round.roster.includes(member.id))
          throw new GameError('只有本局在线的录入成员可以准备下一局。');
        if (typeof command.value !== 'boolean') throw new GameError('请明确选择或取消下一局就绪。',400);
        const signed = this.data.nextReady ?? [];
        if (signed.includes(member.id) === command.value) return;
        this.data.nextReady = command.value ? [...signed,member.id] : signed.filter((id) => id !== member.id);
        break;
      }
      case 'start':
      case 'start-next':
        this.requirePhase(type === 'start' ? 'lobby' : 'results');
        this.requireHost(member);
        if (type === 'start-next' && command.round !== round.id) throw new GameError('请从当前成绩页开始下一局。');
        this.start(now);
        return;
      case 'submit':
      case 'edit-batch': {
        const active = round?.active;
        const progress = this.doEdits(member, command, type === 'submit' ? [command] : command.edits, now);
        if (progress) this.changed(type === 'edit-batch' && this.data.phase === phase && round.active === active
          ? progress : undefined);
        return;
      }
      case 'draft':
        if (this.online(member.id) && this.typingFor(member, command) && typeof command.text === 'string') {
          const value = chars(command.text.replace(/[\p{Cc}\p{Cf}]/gu, '')).slice(0, 96).join('');
          this.setDraft(member.id, value, command.seq, round.mode === 'relay' ? command.turn : null);
        }
        return;
      case 'skip':
        this.requirePhase('playing');
        this.requireHost(member);
        if (round.mode !== 'relay' || command.round !== round.id || command.turn !== round.active) {
          throw new GameError('当前段落已切换。');
        }
        this.endTurn('skipped', now);
        break;
      case 'end-round':
        this.requireHost(member);
        this.requirePhase('playing');
        if (command.round !== round.id) throw new GameError('当前录入批次已切换。');
        this.finishIncomplete(now, 'host');
        break;
      case 'cheer':
        if (phase !== 'playing' || !Object.hasOwn(reactions, command.kind)) return;
        if (now - (this.lastReaction.get(member.id) ?? 0) < 2200) return;
        this.lastReaction.set(member.id, now);
        this.emit({ type: 'cheer', name: member.name, kind: command.kind });
        return;
      case 'reopen-lobby':
      case 'rematch': {
        this.requirePhase('results');
        if (type === 'rematch') {
          this.requireHost(member);
          if (command.round !== undefined && command.round !== round.id) throw new GameError('请从当前成绩页返回大厅。');
        }
        else {
          const at = this.lobbyReopenAt();
          if (command.round !== round.id || !this.online(member.id) || at === null || now < at)
            throw new GameError('暂时无法重开大厅。请查看当前成绩页，等候原成员重连。');
        }
        this.keepLastResult();
        const signed = this.data.nextReady ?? [];
        this.data.phase = 'lobby';
        this.data.round = null;
        delete this.data.nextReady;
        this.lastReaction.clear();
        for (const player of this.seated) {
          if (!this.online(player.id) && member.id !== player.id) player.seat = null;
          player.ready = player.seat !== null && this.online(player.id) && signed.includes(player.id);
        }
        break;
      }
      default:
        throw new GameError('未知操作。', 400);
    }
    this.changed();
  }
}

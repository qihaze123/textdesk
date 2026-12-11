import { noteMistake } from './review.js';
import { validDraft } from './history.js';
import { drawPractice } from './prompts.js';
import { chars, correctCount, judgeCommit, speed } from './rules.js';
import { selectComment } from './awards.js';
import { difficultyOf } from './session-labels.js';
import { draftVersion, newPracticeId } from './practice-save.js';

const player = { id: 'solo', name: '我', seat: 0, ready: true, online: true };

// Elapsed practice uses the monotonic timer. Receipts use the calendar clock.
// An explicit millisecond timestamp continues to drive both clocks for callers.
function practiceTime(at) {
  if (at === undefined) return {wall:Date.now(), tick:Math.floor(performance.now())};
  return typeof at === 'number' ? {wall:at, tick:at} : at;
}

export class Practice {
  used = {};
  difficulty = 'easy';
  number = 0;
  revision = 0;

  elapsedMs = 0;
  activeSince = null;

  constructor(history) {
    this.history = history;
  }

  start(difficulty = this.difficulty, reviewPrompt) {
    if (!reviewPrompt && this.history?.rotate) return this.history.rotate((used) => this.startRound(difficulty, undefined, used));
    return this.startRound(difficulty, reviewPrompt);
  }

  startRound(difficulty, reviewPrompt, previous) {
    this.difficulty = difficultyOf(difficulty);
    let prompt = reviewPrompt;
    if (!prompt) {
      let history = previous ?? this.used;
      try { history = previous ?? this.history?.load?.() ?? history; } catch (error) { this.history?.onError?.(error); }
      const draw = drawPractice(history, this.difficulty);
      prompt = draw.prompt;
      this.used = draw.used;
      try { this.history?.save?.(this.used); } catch (error) { this.history?.onError?.(error); }
    }
    this.id = newPracticeId();
    this.attach();
    this.elapsedMs = 0;
    this.activeSince = null;
    this.finishedAt = null;
    this.number++;
    this.revision++;
    this.phase = 'playing';
    this.prompt = {...prompt, skipEnglish:true};
    this.startAt = null;
    this.record = { position: 0, mistake: false, errors: 0, edit: 0 };
    this.result = null;
    return this.used;
  }

  restore(saved) {
    if (!saved?.practice || saved.phase !== 'results' || !saved.round?.result || !saved.typing) return false;
    this.difficulty = difficultyOf(saved.difficulty);
    this.number = saved.number;
    this.revision = saved.revision;
    this.id = saved.round.id;
    this.finishedAt = saved.round.finishedAt ?? (saved.round.startAt != null ? saved.round.startAt + saved.round.result.ms : saved.serverNow);
    this.prompt = saved.round.prompt;
    this.startAt = saved.round.startAt;
    this.elapsedMs = saved.round.result.ms;
    this.activeSince = null;
    this.record = { ...saved.typing, errors: saved.round.result.errors };
    this.result = saved.round.result;
    this.phase = 'results';
    return true;
  }

  elapsedAt(tick) {
    return this.activeSince === null ? this.elapsedMs : this.elapsedMs + Math.max(0,tick - this.activeSince);
  }

  draftAt(at) {
    if (this.phase !== 'playing') return;
    const time = practiceTime(at);
    return { id: this.id, difficulty: this.difficulty, prompt: this.prompt, number: this.number,
      revision: this.revision, record: { ...this.record }, elapsedMs:this.elapsedAt(time.tick), updatedAt:time.wall };
  }

  attach(draft) {
    this.writer = this.history?.savePractice && {origin:this.id, editor:newPracticeId(), parent:draftVersion(draft), serial:0};
    this.pendingResult = null;
  }

  persist(value, passive = false) {
    const writer = this.writer;
    try {
      if (!writer) {
        if (value.round) this.history?.saveResult?.(value);
        else this.history?.saveDraft?.(value);
        return;
      }
      writer.serial++;
      const accept = (id) => {
        if (this.writer !== writer || id !== writer.editor || this.id === id) return;
        this.id = id;
        this.revision++;
        this.history?.onSeparate?.(this);
      };
      const saved = this.history.savePractice({...writer, passive, value});
      if (saved?.then) {
        const done = saved.then(accept).catch((error) => this.history?.onError?.(error));
        if (value.round) this.pendingResult = done;
      } else accept(saved);
    } catch (error) { this.history?.onError?.(error); }
  }

  checkpoint(now, passive = false) {
    if (this.phase !== 'playing' || !this.record.edit && this.startAt === null && !this.elapsedMs) return;
    const draft = this.draftAt(now);
    this.persist(draft, passive);
    return draft;
  }

  pause(now) {
    if (this.phase !== 'playing' || this.startAt === null) return false;
    const draft = this.checkpoint(now, true);
    this.elapsedMs = draft.elapsedMs;
    this.activeSince = null;
    this.startAt = null;
    return true;
  }

  resume(draft) {
    if (!validDraft(draft)) return false;
    this.id = draft.id;
    this.attach(draft);
    this.prompt = draft.prompt;
    this.number = draft.number;
    this.revision = draft.revision;
    this.difficulty = difficultyOf(draft.difficulty);
    this.record = { ...draft.record };
    this.elapsedMs = draft.elapsedMs;
    this.activeSince = null;
    this.startAt = this.finishedAt = this.result = null;
    this.phase = 'playing';
    return true;
  }

  beginInput(at) {
    if (this.phase !== 'playing' || this.startAt !== null) return false;
    const time = practiceTime(at);
    this.startAt = time.wall - this.elapsedMs;
    this.activeSince = time.tick;
    this.revision++;
    return true;
  }

  submit(edits, at, judge = judgeCommit) {
    const time = practiceTime(at);
    const revision = this.revision;
    for (const { base, text, edit } of edits) {
      if (this.phase !== 'playing' || base !== this.record.position || edit <= this.record.edit) break;
      if (!text) continue;
      this.beginInput(time);
      const judged = judge(this.prompt.text, base, text, (glyphs, index) => {
        this.record.mistakes = noteMistake(this.record.mistakes, glyphs, index);
      }, this.prompt.skipEnglish === true);
      this.record.position = judged.position;
      this.record.mistake = judged.mistake;
      this.record.errors += judged.errors;
      this.record.edit = edit;
      this.revision++;
      if (judged.position === chars(this.prompt.text).length) this.finish(time, true);
    }
    if (this.revision !== revision && this.phase === 'playing') this.checkpoint(time);
  }

  finish(at, full = false) {
    if (this.phase !== 'playing') return;
    const time = practiceTime(at);
    const ms = this.elapsedAt(time.tick);
    const {text, skipEnglish} = this.prompt;
    const count = correctCount(text, this.record.position, skipEnglish === true);
    this.result = { full, ms, count, total: correctCount(text, Infinity, skipEnglish === true), value: speed(count, ms), errors: this.record.errors };
    if (this.record.mistakes?.length) this.result.mistakes = this.record.mistakes;
    this.result.comment = selectComment(this.result);
    this.phase = 'results';
    this.finishedAt = time.wall;
    if (this.startAt !== null) this.startAt = this.finishedAt - ms;
    this.elapsedMs = ms;
    this.activeSince = null;
    this.revision++;
    this.persist(this.snapshot(time));
  }

  snapshot(at) {
    const time = practiceTime(at);
    const { position, mistake, edit, errors } = this.record;
    return {
      practice: true, code: null, name: this.prompt.reviewChars ? '错字复练' : '单人练习', mode: 'race', difficulty: this.difficulty,
      phase: this.phase, revision: this.revision, number: this.number,
      self: player.id, host: player.id, members: [player],
      serverNow: this.activeSince === null ? time.wall : this.startAt + this.elapsedAt(time.tick),
      typing: { position, mistake, edit },
      round: {
        id: this.id, elapsedMs: this.elapsedMs, finishedAt: this.finishedAt, mode: 'race', difficulty: this.difficulty, prompt: this.prompt, startAt: this.startAt,
        roster: [player.id], records: { [player.id]: { position, errors, doneAt: null } }, result: this.result
      }
    };
  }
}

// Unacknowledged edits belong to one member's round and relay turn.
// Both clients reuse the same edit numbers when the service or response is briefly lost.
export class EditOutbox {
  current = null;
  online = false;
  timer = null;
  delay = 0;

  constructor({ send, signal, retrying, resync, recovered, journal }) {
    Object.assign(this, { send, signal, retrying, resync, recovered, journal });
    signal.addEventListener('abort', () => { this.pause(); this.current = null; }, { once: true });
  }

  pause() {
    this.online = false;
    clearTimeout(this.timer);
    this.timer = null;
  }

  forget(current, through = Infinity) {
    while (current?.pending.length && current.pending[0].payload.edit <= through) {
      const {key} = current.pending.shift();
      this.journal?.remove(key);
    }
  }

  acknowledge(current, edit) {
    this.forget(current, edit);
    if (!current.pending.length && (this.delay || current.restoring)) {
      clearTimeout(this.timer);
      this.timer = null;
      this.delay = 0;
      current.restoring = false;
      this.recovered?.();
    }
  }

  update(state) {
    if (this.signal.aborted) return;
    const round = state.round;
    const relay = round?.mode === 'relay';
    const turn = relay ? round.active : null;
    const record = relay ? round.turns[turn] : round?.records?.[state.self];
    if (state.phase !== 'playing' || !state.typing || !record || record.doneAt != null || (relay && record.player !== state.self)) {
      this.pause();
      this.forget(this.current);
      this.current = null;
      this.journal?.restore(state, turn, false);
      return;
    }
    if (this.current?.round !== round.id || this.current.turn !== turn) {
      this.pause();
      this.forget(this.current);
      this.delay = 0;
      const pending = this.journal?.restore(state, turn, true) ?? [];
      this.current = { round: round.id, turn, pending, restoring:pending.length > 0, busy: false, confirmed: { edit: -1, position: 0, mistake: false } };
    }
    this.online = true;
    const c = this.current, remote = state.typing;
    if (remote.edit >= c.confirmed.edit) {
      c.confirmed = { edit: remote.edit, writer:remote.writer, position: remote.position, mistake: Boolean(remote.mistake || remote.wrong) };
      const replaced = remote.writer && c.pending.length && remote.edit >= c.pending[0].payload.edit &&
        !c.pending.some(({payload}) => payload.edit === remote.edit && payload.writer === remote.writer);
      if (!replaced) this.acknowledge(c, remote.edit);
      const next = c.pending[0]?.payload;
      if (replaced || next && (next.base !== remote.position || next.parent !== remote.edit ||
          (remote.writer && next.parentWriter && remote.writer !== next.parentWriter))) {
        this.forget(c);
        this.pause();
        this.delay = 0;
        this.current = { ...c, pending: [], restoring:false, busy: false };
        this.resync?.('另一处输入已更新，已恢复服务端进度。');
        return;
      }
    }
    this.flush();
  }

  get position() {
    return this.current?.pending.at(-1)?.after ?? this.current?.confirmed;
  }

  add(payload, position, mistake, errors = Number(mistake)) {
    if (!this.current || this.signal.aborted) return;
    const previous = this.position;
    payload = {...payload, parent:previous.edit, writer:this.journal?.writer, parentWriter:previous.writer};
    const key = this.journal?.save(payload, errors);
    this.current.pending.push({ key, payload, after: { edit: payload.edit, writer:payload.writer, position, mistake } });
    this.flush();
  }

  async flush() {
    const c = this.current;
    if (!c || c.busy || this.timer || !this.online || !c.pending.length || this.signal.aborted) return;
    c.busy = true;
    const batch = c.pending.slice(0, 8), last = batch.at(-1).after;
    try {
      await this.send({ round: c.round, turn: c.turn, retry: true, edits: batch.map((item) => item.payload) });
      if (c !== this.current) return;
      if (last.edit > c.confirmed.edit) c.confirmed = last;
      this.acknowledge(c, last.edit);
      this.delay = 0;
    } catch (error) {
      if (c !== this.current || this.signal.aborted) return;
      // An SSE acknowledgment can arrive even when the HTTP response disappears.
      if (c.confirmed.edit < last.edit) {
        if (error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status)) {
          this.forget(c);
          this.pause();
          this.resync?.(error.message);
          return;
        }
        if (!this.delay) this.retrying?.();
        this.delay = Math.min(4000, this.delay ? this.delay * 2 : 250);
        if (this.online) this.timer = setTimeout(() => { this.timer = null; this.flush(); }, this.delay);
      }
    } finally {
      c.busy = false;
      if (c === this.current) this.flush();
    }
  }
}

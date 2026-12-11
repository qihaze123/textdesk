import { personalRecord } from './history.js';

export const newPracticeId = () => 'solo-' + Array.from(crypto.getRandomValues(new Uint8Array(16)),
  (byte) => byte.toString(16).padStart(2, '0')).join('');

export function draftVersion(draft) {
  if (!draft) return '';
  return [draft.editor ?? 'legacy', draft.record.edit, draft.record.position, draft.record.errors].join('/');
}

// Keep independent finishes on different devices as independent receipts.
// A source cursor makes restoring the same copy safe after typing or finishing here.
export function restorePractice(incoming, original, cursor, target) {
  const edit = incoming.record.edit;
  const sameMaterial = (head) => head?.prompt?.text === incoming.prompt.text && head.prompt.title === incoming.prompt.title &&
    (head.prompt.skipEnglish === true) === (incoming.prompt.skipEnglish === true) &&
    (head.difficulty ?? 'easy') === incoming.difficulty && head.prompt.reviewSource === incoming.prompt.reviewSource &&
    JSON.stringify(head.prompt.reviewChars) === JSON.stringify(incoming.prompt.reviewChars);
  if (!cursor && (original?.status || (sameMaterial(original) && original.record.edit >= edit &&
      original.record.position >= incoming.record.position && original.record.errors >= incoming.record.errors))) {
    return {id:incoming.id, status:'existing'};
  }
  if (target && cursor) {
    const pristine = target.receivedFrom === incoming.id && sameMaterial(target);
    if (pristine && edit >= target.record.edit && incoming.record.position >= target.record.position &&
        incoming.record.errors >= target.record.errors && (edit > target.record.edit || incoming.elapsedMs > target.elapsedMs)) {
      const draft = {...incoming, id:cursor.id, receivedFrom:incoming.id, elapsedMs:Math.max(incoming.elapsedMs, target.elapsedMs)};
      return {id:cursor.id, status:'updated', draft, cursor:{id:cursor.id, edit:Math.max(edit, cursor.edit)}};
    }
    if (edit <= cursor.edit) return {id:cursor.id, status:'existing'};
  }
  // A filesystem writer might have published the cursor just before it stopped.
  const id = cursor && !target ? cursor.id : newPracticeId();
  return {id, status:'added', draft:{...incoming, id, receivedFrom:incoming.id}, cursor:{id, edit}};
}

// Call inside the store's write transaction. An editor keeps its original
// receipt unless another editor changed the point from which it resumed.
export function practiceWrite(change, original, alternate) {
  const {origin, editor, parent, serial, passive, value} = change;
  const result = Boolean(value.round?.result);
  let id = origin, head = original;
  if (alternate) { id = editor; head = alternate; }
  else if (original && original.editor !== editor &&
    (original.status || draftVersion(original) !== parent)) {
    if (passive) return {id};
    if (result && !original.editor && original.status) {
      const row = personalRecord(value);
      if (['endedAt','status','count','ms','errors','comment'].every((key) => original[key] === row[key])) return {id};
    }
    id = editor;
    head = null;
  }
  if (head?.status || head?.editor === editor && head.serial >= serial) return {id};
  if (passive && head && head.editor !== editor && value.record.edit === head.record.edit) {
    if (value.elapsedMs > head.elapsedMs) return {id, draft:{...head, elapsedMs:value.elapsedMs, updatedAt:value.updatedAt}};
    return {id};
  }
  if (result) {
    const row = personalRecord(value);
    return {id, row:{...row, id, editor, serial}};
  }
  return {id, draft:{...value, id, editor, serial}};
}

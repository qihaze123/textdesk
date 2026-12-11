const esc = '\x1b';
const move = (row, column = 1) => esc + '[' + row + ';' + column + 'H';
const hide = esc + '[?25l';
const show = esc + '[?25h';

export function renderFrame(previous, { lines, cursor }) {
  const before = previous?.lines ?? [];
  const updates = [];
  for (let i = 0; i < Math.max(before.length, lines.length); i++) {
    if (lines[i] !== before[i]) updates.push(move(i + 1) + esc + '[2K' + (lines[i] ?? ''));
  }
  const changes = updates.join('');
  const old = previous?.cursor;
  const stationary = cursor && old?.row === cursor.row && old.column === cursor.column;
  // Preserve the system IME anchor while updating the clock or a teammate's progress.
  if (stationary) return changes ? esc + '7' + changes + esc + '8' : '';
  let output = !previous ? hide + esc + '[2J' : !cursor && old ? hide : '';
  output += changes;
  if (cursor) output += move(cursor.row, cursor.column) + (old ? '' : show);
  return output;
}

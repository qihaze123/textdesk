const pasteStart = '\x1b[200~';
const pasteEnd = '\x1b[201~';
const maxFieldPaste = 2048; // Invite commands can contain the full service address twice.
const escapeSequence = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O[@-~])/;
const keys = new Map([
  ['\x03', 'exit'], ['\x07', 'menu'], ['\x0c', 'redraw'], ['\x15', 'clear'],
  ['\r', 'enter'], ['\n', 'enter'], ['\x7f', 'backspace'], ['\b', 'backspace'],
  ['\x1b[A', 'up'], ['\x1bOA', 'up'], ['\x1b[B', 'down'], ['\x1bOB', 'down'],
  ['\x1b[5~', 'pageUp'], ['\x1b[6~', 'pageDown']
]);

export function readTerminal(input, emit) {
  let waiting = '';
  let pasted = null;
  let timer;

  function handle(chunk) {
    clearTimeout(timer);
    waiting += chunk;
    while (waiting) {
      if (pasted !== null) {
        const edge = waiting.indexOf(pasteEnd);
        if (edge < 0) {
          const drop = Math.max(0, waiting.length - pasteEnd.length + 1);
          pasted += waiting.slice(0, Math.min(drop, maxFieldPaste - pasted.length));
          waiting = waiting.slice(drop);
          return;
        }
        const text = pasted + waiting.slice(0, Math.min(edge, maxFieldPaste - pasted.length));
        waiting = waiting.slice(edge + pasteEnd.length);
        pasted = null;
        emit('paste', text);
        continue;
      }

      if (waiting.startsWith(pasteStart)) {
        waiting = waiting.slice(pasteStart.length);
        pasted = '';
        continue;
      }
      if (waiting[0] === '\x1b') {
        const sequence = escapeSequence.exec(waiting)?.[0];
        if (sequence) {
          waiting = waiting.slice(sequence.length);
          if (keys.has(sequence)) emit(keys.get(sequence));
          continue;
        }
        // A committed IME word can arrive in the same read as the preceding Esc.
        if (waiting.charCodeAt(1) > 127) {
          waiting = waiting.slice(1);
          emit('escape');
          continue;
        }
        if (waiting === '\x1b' || /^\x1b(?:\[[0-?]*[ -/]*|O)$/.test(waiting)) {
          timer = setTimeout(() => {
            if (waiting === '\x1b') emit('escape');
            waiting = '';
          }, 70);
          return;
        }
        waiting = waiting.slice(2);
        continue;
      }
      const text = /^[^\x00-\x1f\x7f]+/.exec(waiting)?.[0];
      if (text) {
        waiting = waiting.slice(text.length);
        emit('text', text);
      } else {
        const key = keys.get(waiting[0]);
        waiting = waiting.slice(1);
        if (key) emit(key);
      }
    }
  }

  input.setEncoding('utf8');
  input.on('data', handle);
  return () => {
    clearTimeout(timer);
    input.off('data', handle);
  };
}

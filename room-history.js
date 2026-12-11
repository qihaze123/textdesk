import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { memberResult } from './public/review.js';
import { compatibleResult } from './public/history.js';
import { difficultyOf } from './public/session-labels.js';

export function archiveResult(root, data) {
  const { round, number } = data;
  if (data.phase !== 'results' || !round?.result || data.historyLast === number) return;
  const directory = join(root, 'history', data.code);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, number + '.json');
  const { id, mode, difficulty, prompt, startAt, finishedAt, finishReason } = round;
  const item = { code: data.code, name: data.name, number, round: { id, mode, difficulty: difficultyOf(difficulty),
    prompt: { id: prompt.id, title: prompt.title }, startAt, finishedAt: finishedAt ?? data.updatedAt, finishReason, result: compatibleResult(round) } };
  writeFileSync(path + '.new', JSON.stringify(item), { mode: 0o600 });
  renameSync(path + '.new', path);
  data.historyFirst ??= number;
  data.historyLast = number;
}

export async function archivePage(root, data, before, self) {
  const high = Math.min(data.historyLast ?? 0, before - 1);
  const low = Math.max(data.historyFirst ?? 1, high - 9);
  if (high < low) return { rounds: [], nextBefore: null };
  const directory = join(root, 'history', data.code);
  const rounds = await Promise.all(Array.from({ length: high - low + 1 }, async (_, index) =>
    JSON.parse(await readFile(join(directory, (high - index) + '.json'), 'utf8'))));
  if (self) for (const item of rounds) item.round.result = memberResult(item.round.result, self);
  return { rounds, nextBefore: low > data.historyFirst ? low : null };
}

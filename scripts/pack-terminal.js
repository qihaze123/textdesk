import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = fileURLToPath(new URL('../public/terminal/', import.meta.url));
mkdirSync(destination, { recursive: true });
const result = spawnSync(process.execPath, [process.env.npm_execpath, 'pack', '--ignore-scripts',
  '--pack-destination', destination], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

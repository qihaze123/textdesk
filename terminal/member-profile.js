import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withFileLock } from './file-lock.js';

export function writeSetting(path, value) {
  const temporary = path + '.' + randomUUID();
  mkdirSync(dirname(path), {recursive:true, mode:0o700});
  writeFileSync(temporary, value, {mode:0o600, flag:'wx'});
  try { renameSync(temporary, path); }
  catch (error) { unlinkSync(temporary); throw error; }
}

export function memberProfile(directory, name) {
  const path = join(directory, name + '.json');
  const defaults = () => ({passes:{}, nickname:'', sound:false});
  const profile = defaults();
  let warning = '', pending = [];
  function read() {
    let data;
    try { data = JSON.parse(readFileSync(path, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return defaults(); throw error; }
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        data.passes != null && (typeof data.passes !== 'object' || Array.isArray(data.passes))) {
      throw Error('成员存档格式有误。');
    }
    return {...defaults(), ...data, passes:data.passes ?? {}};
  }
  function adopt(next) {
    for (const key of Object.keys(profile)) if (!Object.hasOwn(next, key)) delete profile[key];
    Object.assign(profile, next);
  }
  // A failed write can be retried without replacing a newer room token or
  // preference that another terminal saved while the file was unavailable.
  function rememberChanges(before, after, section) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (section === 'profile' && ['passes', 'visits', 'entries'].includes(key)) continue;
      if (before[key] !== after[key]) pending.push({section, key, before:before[key], after:after[key]});
    }
  }
  function latest() {
    const data = read();
    for (const change of pending) {
      const fields = change.section === 'profile' ? data : (data[change.section] ??= {});
      const before = fields[change.key];
      let matches = before === change.before;
      if (change.section === 'entries') matches = Boolean(before) === Boolean(change.before);
      if (change.section === 'visits') matches = before?.at === change.before?.at && before?.name === change.before?.name;
      if (!matches) continue;
      if (change.after === undefined) delete fields[change.key];
      else fields[change.key] = change.after;
    }
    return data;
  }
  function refresh() {
    try { adopt(latest()); if (!pending.length) warning = ''; }
    catch { warning = '本机成员文件无法读取，已有文件已保留。'; }
    return profile;
  }
  refresh();
  return {
    profile, refresh, get warning() { return warning; },
    update(edit) {
      try {
        withFileLock(directory, name + '-settings', () => {
          const next = latest();
          edit(next);
          writeSetting(path, JSON.stringify(next));
          pending = [];
          warning = '';
          adopt(next);
        });
      } catch (error) {
        // Retain the active room identity for this process if the disk is unavailable.
        const next = {...profile, passes:{...profile.passes}, ...(profile.visits && {visits:{...profile.visits}}),
          ...(profile.entries && {entries:{...profile.entries}})};
        edit(next);
        rememberChanges(profile, next, 'profile');
        rememberChanges(profile.passes, next.passes, 'passes');
        rememberChanges(profile.visits ?? {}, next.visits ?? {}, 'visits');
        rememberChanges(profile.entries ?? {}, next.entries ?? {}, 'entries');
        adopt(next);
        warning = '成员身份或设置暂时仅保存在当前终端，请检查本机存档。';
        throw error;
      }
    }
  };
}

export function expireRoom(profile, link, token) {
  if (profile.passes[link] !== token) return;
  delete profile.passes[link];
  if (profile.visits) delete profile.visits[link];
  if (profile.last === link) delete profile.last;
}

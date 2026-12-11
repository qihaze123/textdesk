import { readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { editFileKey, editLifetime } from '../public/room-edit-journal.js';
import { writeSetting } from './member-profile.js';

export function fileEditStore(directory) {
  function path(key) {
    if (!editFileKey.test(key)) throw Error('无效的待同步输入编号。');
    return join(directory, key);
  }
  return {
    keys() {
      let names;
      try { names = readdirSync(directory); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      // A process can stop between writing its private file and renaming it.
      for (const name of names) {
        const [key,temporary] = name.split('.');
        if (!temporary || !editFileKey.test(key) || !/^[a-f0-9-]{36}$/.test(temporary) || name !== key + '.' + temporary) continue;
        const file = join(directory,name);
        try { if (Date.now() - statSync(file).mtimeMs > editLifetime) unlinkSync(file); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      return names.filter((name) => editFileKey.test(name));
    },
    read(key) {
      try { return readFileSync(path(key),'utf8'); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
    write: (key, value) => writeSetting(path(key), value),
    remove(key) {
      try { unlinkSync(path(key)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  };
}

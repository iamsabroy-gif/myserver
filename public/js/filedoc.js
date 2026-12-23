// Saving for apps that edit one file: asks for a name the first time, notices
// when the file was changed somewhere else, and asks before unsaved work is lost.
import { api, join, filesChanged } from './api.js';
import { attempt, confirmBox, promptBox, toast } from './ui.js';
import { unsaved } from './apps.js';

/** make(path) returns a Blob with the file's contents. onChange() runs when the title or state should be redrawn. */
export function fileDoc({ path = null, mtime = null, title, make, onChange }) {
  const key = {};
  let version = 0, savedVersion = 0, saved = null;
  const doc = {
    path, saving: false,
    get dirty() { return version !== savedVersion; },
    name: () => doc.path?.split('/').at(-1) ?? title,
    touch() { version++; unsaved.add(key); onChange(); },
    save(as) {
      if (doc.saving) return Promise.resolve(false);
      return (saved = write(as));
    },
    async canClose(save = doc.save) {
      await saved; // closing right after pressing Save shouldn't ask again
      if (!doc.dirty) return true;
      const what = await confirmBox({ title: `Save changes to “${doc.name()}”?`, buttons: [{ label: 'Don’t save', value: 'drop', danger: true }, { label: 'Save', value: 'save' }] });
      return what === 'drop' || (what === 'save' && save());
    },
    closed: () => unsaved.delete(key),
  };
  return doc;

  async function write(as) {
    let to = as ?? doc.path;
    if (!to) {
      const n = await promptBox({ title: 'Save in Documents as', value: title, button: 'Save', selectStem: true });
      if (!n) return false;
      to = join('Documents', /\.\w+$/.test(n) ? n : `${n}${/\.\w+$/.exec(title)[0]}`);
    }
    const replacing = to === doc.path;
    doc.saving = true;
    onChange();
    try {
      const now = version;
      const blob = await make(to);
      let r;
      try {
        r = await api.save(to, blob, replacing ? { overwrite: true, ifMtime: mtime } : {});
      } catch (e) {
        if (e.status !== 409 || !replacing) throw e;
        if (!(await confirmBox({ title: 'Replace the newer version?', text: `“${doc.name()}” was changed somewhere else since you opened it. Saving replaces those changes.`, buttons: [{ label: 'Replace', value: true, danger: true }] }))) return false;
        r = await api.save(to, blob, { overwrite: true });
      }
      doc.path = r.path;
      mtime = r.mtime;
      savedVersion = now;
      if (!doc.dirty) unsaved.delete(key);
      filesChanged();
      return true;
    } catch (e) {
      toast(`Couldn’t save: ${e.message}`, { error: true });
      return false;
    } finally {
      doc.saving = false;
      onChange();
    }
  }
}
/** A file's bytes and the date to give fileDoc(), or undefined after showing what went wrong. */
export const readFile = (item) => attempt(async () => {
  const r = await api.raw(item.path);
  return { mtime: r.headers.get('x-mtime'), bytes: await r.arrayBuffer() };
});

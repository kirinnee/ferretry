import type { RootHandle } from '@ferretry/kernel/contract';
import { contentHash, type FileSet, type Sha256 } from '../lib/files.ts';
import { refusePlugin } from '../lib/registry/package.ts';
import type { PluginInstallFolders } from '../lib/registry/ports.ts';
import { fenced } from './roots.ts';
import { RootSourceFolders } from './source-folders.ts';

/** The same no-follow reader as local plugins, with a recoverable, whole-folder staged replacement. */
export class RootPluginInstallFolders implements PluginInstallFolders {
  readonly #sources: RootSourceFolders;
  #tail: Promise<void> = Promise.resolve();
  constructor(
    private readonly root: RootHandle,
    private readonly sha256: Sha256,
  ) {
    this.#sources = new RootSourceFolders(root);
  }

  async #recover(id: string): Promise<void> {
    const stage = `.registry-stage/${id}`;
    await this.#plain('.registry-stage');
    if (!(await this.#plain(stage))) return;
    const backup = `${stage}/before`;
    const before = await this.#plain(backup);
    const next = await this.#plain(`${stage}/next`);
    if (before) {
      const saved = (await this.read(backup))!;
      if (!(await this.root.lstat(fenced(this.root, id)))) {
        await this.root.rename(fenced(this.root, backup), fenced(this.root, id));
        await this.#landed(id, async () => {
          if (!(await this.#sources.create(id, saved))) await this.#sources.create(backup, saved);
        });
      } else {
        const marker = await this.root.lstat(fenced(this.root, `${stage}/next-hash`));
        const digest =
          marker?.kind === 'file' && marker.links === 1
            ? await this.root.readText(fenced(this.root, `${stage}/next-hash`), 128)
            : undefined;
        const landed = await this.read(id);
        if (next || landed === undefined || digest !== (await contentHash(landed, this.sha256)))
          return refusePlugin(`${id}: a conflicting folder is present; the original backup was kept in ${backup}.`);
      }
    }
    await this.root.remove(fenced(this.root, stage));
  }

  async #landed(path: string, restore: () => Promise<void>): Promise<void> {
    const stat = await this.root.lstat(fenced(this.root, path));
    if (stat?.kind === 'directory') return;
    // rename moves a leaf link, never its target. Remove that name without following it.
    // A staged leaf may have changed after the earlier no-follow read.
    try {
      await this.root.remove(fenced(this.root, path), { onlyIfEmpty: true });
    } finally {
      // A local folder may now occupy the checked name. Keep it and persist the safe backup instead.
      await restore();
    }
    return refusePlugin(`${path}: a moved folder was not plain; the replacement was refused.`);
  }

  async #plain(path: string): Promise<boolean> {
    const stat = await this.root.lstat(fenced(this.root, path));
    if (stat === undefined) return false;
    if (stat.kind !== 'directory') return refusePlugin(`${path}: staging requires a plain folder; nothing was moved.`);
    return true;
  }

  async recover(): Promise<void> {
    const before = this.#tail;
    let release!: () => void;
    this.#tail = new Promise(resolve => {
      release = resolve;
    });
    await before;
    try {
      await this.#plain('.registry-stage');
      for (const entry of await this.root.entries(fenced(this.root, '.registry-stage')))
        if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(entry.name)) await this.#recover(entry.name);
    } finally {
      release();
    }
  }

  async read(id: string): Promise<FileSet | undefined> {
    const read = await this.#sources.read(id, { strict: true });
    if (read?.ok === false) return refusePlugin(`${id}/${read.reason}`);
    if (read === undefined && (await this.root.lstat(fenced(this.root, id))))
      return refusePlugin(`${id}: the destination is not a plain plugin folder.`);
    return read?.files;
  }

  async replace(
    id: string,
    expected: string | undefined,
    files: FileSet | undefined,
    placed?: () => void,
  ): Promise<void> {
    const before = this.#tail;
    let release!: () => void;
    this.#tail = new Promise(resolve => {
      release = resolve;
    });
    await before;
    const stage = `.registry-stage/${id}`;
    let staged = false;
    try {
      await this.#recover(id);
      const current = await this.read(id);
      if ((current === undefined ? undefined : await contentHash(current, this.sha256)) !== expected)
        return refusePlugin(`${id}: the plugin changed after review. Review it again.`);
      if (files !== undefined && !(await this.#sources.create(`${stage}/next`, files)))
        return refusePlugin(`${id}: a staged plugin already exists.`);
      staged = true;
      if (files !== undefined)
        await this.root.writeText(fenced(this.root, `${stage}/next-hash`), await contentHash(files, this.sha256));
      else await this.root.makeDirectory(fenced(this.root, stage));
      // Recheck after the staged write: an editor may have saved during it.
      const checked = await this.read(id);
      if ((checked === undefined ? undefined : await contentHash(checked, this.sha256)) !== expected)
        return refusePlugin(`${id}: the plugin changed while its replacement was prepared.`);
      if (current !== undefined) {
        await this.root.rename(fenced(this.root, id), fenced(this.root, `${stage}/before`));
        await this.#landed(`${stage}/before`, async () => {
          await this.#sources.create(id, current);
        });
        // Validate the moved folder before deleting it or exposing any replacement. A save can race with rename.
        const captured = await this.read(`${stage}/before`);
        if (captured === undefined || (await contentHash(captured, this.sha256)) !== expected)
          return refusePlugin(`${id}: the plugin changed while it was captured; its backup was kept.`);
      }
      if (files !== undefined) {
        await this.#plain(`${stage}/next`);
        await this.root.rename(fenced(this.root, `${stage}/next`), fenced(this.root, id));
        await this.#landed(id, async () => {});
        placed?.();
        await this.#recover(id);
      } else {
        // Only the captured name is removed. An editor recreating <id> keeps that new folder.
        await this.#plain(`${stage}/before`);
        await this.root.remove(fenced(this.root, stage));
      }
      staged = false;
    } finally {
      try {
        if (staged) await this.#recover(id);
      } finally {
        release();
      }
    }
  }
}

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
    const backup = `.registry-stage/${id}/before`;
    if (await this.root.lstat(fenced(this.root, backup))) {
      if (!(await this.root.lstat(fenced(this.root, id))))
        await this.root.rename(fenced(this.root, backup), fenced(this.root, id));
      else await this.root.remove(fenced(this.root, backup));
    }
    if (await this.root.lstat(fenced(this.root, `.registry-stage/${id}`)))
      await this.root.remove(fenced(this.root, `.registry-stage/${id}`));
  }

  async recover(): Promise<void> {
    const before = this.#tail;
    let release!: () => void;
    this.#tail = new Promise(resolve => {
      release = resolve;
    });
    await before;
    try {
      for (const entry of await this.root.entries(fenced(this.root, '.registry-stage')))
        if (entry.kind === 'directory' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(entry.name))
          await this.#recover(entry.name);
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

  async replace(id: string, expected: string | undefined, files: FileSet | undefined): Promise<void> {
    const before = this.#tail;
    let release!: () => void;
    this.#tail = new Promise(resolve => {
      release = resolve;
    });
    await before;
    const stage = `.registry-stage/${id}`;
    let moved = false;
    try {
      await this.#recover(id);
      const current = await this.read(id);
      if ((current === undefined ? undefined : await contentHash(current, this.sha256)) !== expected)
        return refusePlugin(`${id}: the plugin changed after review. Review it again.`);
      if (files === undefined) {
        await this.#sources.remove(id);
        return;
      }
      if (!(await this.#sources.create(`${stage}/next`, files)))
        return refusePlugin(`${id}: a staged plugin already exists.`);
      // Recheck after the staged write: an editor may have saved during it.
      const checked = await this.read(id);
      if ((checked === undefined ? undefined : await contentHash(checked, this.sha256)) !== expected)
        return refusePlugin(`${id}: the plugin changed while its replacement was prepared.`);
      if (current !== undefined) {
        await this.root.rename(fenced(this.root, id), fenced(this.root, `${stage}/before`));
        moved = true;
      }
      await this.root.rename(fenced(this.root, `${stage}/next`), fenced(this.root, id));
      moved = false;
    } finally {
      try {
        // If the second rename failed, restore the exact original directory, including its generated listing.
        if (moved && !(await this.root.lstat(fenced(this.root, id))))
          await this.root.rename(fenced(this.root, `${stage}/before`), fenced(this.root, id));
        if (await this.root.lstat(fenced(this.root, stage))) await this.root.remove(fenced(this.root, stage));
      } finally {
        release();
      }
    }
  }
}

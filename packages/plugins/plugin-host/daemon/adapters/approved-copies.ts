import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import { countedPaths, type FileSet, MAX_BUNDLE_BYTES } from '../lib/files.ts';
import type { ApprovedCopies, Half } from '../lib/ports.ts';
import { fenced } from './roots.ts';
import { RootSourceFolders } from './source-folders.ts';

/** Where copies live under the plugin's own `downloads` root: `plugins/<id>/<hash>/…`, and beside each its built halves `<hash>.client.js` and `<hash>.daemon.js`. */
const BUILT: Readonly<Record<Half, string>> = { client: '.client.js', daemon: '.daemon.js' };
const BASE = 'plugins';
/** What approved bytes are written as: the owner can read them, nothing writes them (a folder is `0500`, so a file cannot be added either). */
const FILE_MODE = 0o400;
const FOLDER_MODE_LOCKED = 0o500;
const FOLDER_MODE_OPEN = 0o700;

/**
 * THE APPROVED COPIES: every approved version, stored by the hash of its files, in this plugin's private state (`0700`).
 * What a plugin's process runs is read from here and nowhere else, so a save to the editable folder changes nothing that
 * runs. Written only by an owner's approval, from the very bytes that were hashed. The BUILT FILE of each half is kept beside
 * its copy, named by the copy's hash and built exactly once at the approval: what runs and what is served after a restart is
 * those bytes, checked against the hash the approval record holds, never a second build. A daemon process is started on
 * the built file (`builtPath`), never on the copy's own source.
 *
 * READ-ONLY, so a load can only reach approved bytes: every file of a copy is written `0400` and every folder of it is made
 * `0500` once the files are in, and the built files are `0400` too. The process runs with the owner's rights, so this is not
 * a jail (it can `chmod` what it owns); it makes an accidental or naive write fail loudly, and a copy that was changed
 * without a `chmod` is a copy that no longer hashes to its name, which is checked at every boot. Removal turns the folders
 * writable first.
 */
export class RootApprovedCopies implements ApprovedCopies {
  constructor(private readonly root: RootHandle) {}

  dir(id: string, hash: string): FencedPath {
    return fenced(this.root, `${BASE}/${id}/${hash}`);
  }

  async write(id: string, hash: string, files: FileSet): Promise<FencedPath> {
    // The same version approved again (to make it ready again) writes over a copy that is already locked.
    await this.#open(`${BASE}/${id}/${hash}`);
    const folders = new Set<string>([`${BASE}/${id}/${hash}`]);
    for (const path of countedPaths(files)) {
      await this.root.publish(fenced(this.root, `${BASE}/${id}/${hash}/${path}`), files.get(path) as Uint8Array, {
        mode: FILE_MODE,
      });
      const parts = path.split('/').slice(0, -1);
      for (let depth = 1; depth <= parts.length; depth += 1)
        folders.add(`${BASE}/${id}/${hash}/${parts.slice(0, depth).join('/')}`);
    }
    // Deepest first: a folder is locked only after everything in it is in place.
    for (const folder of [...folders].sort((a, b) => b.length - a.length))
      await this.root.setMode(fenced(this.root, folder), FOLDER_MODE_LOCKED);
    return this.dir(id, hash);
  }

  /** Makes every folder of a copy writable again (so it can be written over or removed); nothing when there is no such copy. */
  async #open(relative: string): Promise<void> {
    const folder = fenced(this.root, relative);
    if ((await this.root.lstat(folder))?.kind !== 'directory') return;
    await this.root.setMode(folder, FOLDER_MODE_OPEN);
    for (const entry of await this.root.entries(folder))
      if (entry.kind === 'directory') await this.#open(`${relative}/${entry.name}`);
  }

  async read(id: string, hash: string, options?: { readonly strict: true }): Promise<FileSet | undefined> {
    if (options?.strict) {
      const source = await new RootSourceFolders(this.root).read(`${BASE}/${id}/${hash}`, options);
      if (source?.ok === false) throw new Error(source.reason);
      return source?.files;
    }
    const top = fenced(this.root, `${BASE}/${id}/${hash}`);
    if ((await this.root.lstat(top))?.kind !== 'directory') return undefined;
    const files = new Map<string, Uint8Array>();
    let odd = false;
    const visit = async (relative: string): Promise<void> => {
      for (const entry of await this.root.entries(
        fenced(this.root, `${BASE}/${id}/${hash}/${relative}`.replace(/\/$/u, '')),
      )) {
        if (entry.kind === 'directory') await visit(`${relative}${entry.name}/`);
        else if (entry.kind !== 'file') odd = true;
        else
          files.set(
            `${relative}${entry.name}`,
            await this.root.readBytes(fenced(this.root, `${BASE}/${id}/${hash}/${relative}${entry.name}`)),
          );
      }
    };
    await visit('');
    // A link or special file in a copy is never read through: a copy that holds one is not the copy that was approved.
    return odd ? undefined : files;
  }

  builtPath(id: string, hash: string, half: Half): FencedPath {
    return fenced(this.root, `${BASE}/${id}/${hash}${BUILT[half]}`);
  }

  async writeBuilt(id: string, hash: string, half: Half, bytes: Uint8Array): Promise<void> {
    await this.root.publish(this.builtPath(id, hash, half), bytes, { mode: FILE_MODE });
  }

  async readBuilt(id: string, hash: string, half: Half): Promise<Uint8Array | undefined> {
    const path = this.builtPath(id, hash, half);
    return (await this.root.lstat(path))?.kind === 'file'
      ? await this.root.readBytes(path, MAX_BUNDLE_BYTES)
      : undefined;
  }

  async prune(id: string, keep?: readonly string[]): Promise<void> {
    const folder = fenced(this.root, `${BASE}/${id}`);
    if (keep === undefined) {
      for (const entry of await this.root.entries(folder))
        if (entry.kind === 'directory') await this.#open(`${BASE}/${id}/${entry.name}`);
      await this.root.remove(folder);
      return;
    }
    for (const entry of await this.root.entries(folder))
      if (
        !keep.some(
          hash => entry.name === hash || Object.values(BUILT).some(suffix => entry.name === `${hash}${suffix}`),
        )
      ) {
        if (entry.kind === 'directory') await this.#open(`${BASE}/${id}/${entry.name}`);
        await this.root.remove(fenced(this.root, `${BASE}/${id}/${entry.name}`));
      }
  }
}

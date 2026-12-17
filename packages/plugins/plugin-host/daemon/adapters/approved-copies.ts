import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import { countedPaths, type FileSet, MAX_BUNDLE_BYTES } from '../lib/files.ts';
import type { ApprovedCopies } from '../lib/ports.ts';
import { fenced } from './roots.ts';

/** Where copies live under the plugin's own `downloads` root: `plugins/<id>/<hash>/…`, and beside each its client bundle `<hash>.client.js`. */
const BUNDLE = '.client.js';
const BASE = 'plugins';

/**
 * THE APPROVED COPIES: every approved version, stored by the hash of its files, in this plugin's private state (`0700`).
 * What a plugin's process runs is read from here and nowhere else, so a save to the editable folder changes nothing that
 * runs. Written only by an owner's approval, from the very bytes that were hashed. The client bundle built from a copy is
 * kept beside it, named by the copy's hash and built exactly once: what is served after a restart is those bytes, checked
 * against the hash the approval record holds, never a second build.
 */
export class RootApprovedCopies implements ApprovedCopies {
  constructor(private readonly root: RootHandle) {}

  dir(id: string, hash: string): FencedPath {
    return fenced(this.root, `${BASE}/${id}/${hash}`);
  }

  async write(id: string, hash: string, files: FileSet): Promise<FencedPath> {
    for (const path of countedPaths(files))
      await this.root.publish(fenced(this.root, `${BASE}/${id}/${hash}/${path}`), files.get(path) as Uint8Array);
    return this.dir(id, hash);
  }

  async read(id: string, hash: string): Promise<FileSet | undefined> {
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

  async writeBundle(id: string, hash: string, bytes: Uint8Array): Promise<void> {
    await this.root.publish(fenced(this.root, `${BASE}/${id}/${hash}${BUNDLE}`), bytes);
  }

  async readBundle(id: string, hash: string): Promise<Uint8Array | undefined> {
    const path = fenced(this.root, `${BASE}/${id}/${hash}${BUNDLE}`);
    return (await this.root.lstat(path))?.kind === 'file'
      ? await this.root.readBytes(path, MAX_BUNDLE_BYTES)
      : undefined;
  }

  async prune(id: string, keep?: readonly string[]): Promise<void> {
    const folder = fenced(this.root, `${BASE}/${id}`);
    if (keep === undefined) {
      await this.root.remove(folder);
      return;
    }
    for (const entry of await this.root.entries(folder))
      if (!keep.some(hash => entry.name === hash || entry.name === `${hash}${BUNDLE}`))
        await this.root.remove(fenced(this.root, `${BASE}/${id}/${entry.name}`));
  }
}

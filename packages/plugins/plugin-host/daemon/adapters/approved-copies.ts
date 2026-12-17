import type { RootHandle } from '@ferretry/kernel/contract';
import { countedPaths, type FileSet } from '../lib/files.ts';
import type { ApprovedCopies } from '../lib/ports.ts';
import { fenced } from './roots.ts';

/** Where copies live under the plugin's own `downloads` root: `plugins/<id>/<hash>/…`. */
const BASE = 'plugins';

/**
 * THE APPROVED COPIES: every approved version, stored by the hash of its files, in this plugin's private state (`0700`).
 * What a plugin's process runs is read from here and nowhere else, so a save to the editable folder changes nothing that
 * runs. Written only by an owner's approval, from the very bytes that were hashed.
 */
export class RootApprovedCopies implements ApprovedCopies {
  constructor(private readonly root: RootHandle) {}

  dir(id: string, hash: string): string {
    return fenced(this.root, `${BASE}/${id}/${hash}`);
  }

  async write(id: string, hash: string, files: FileSet): Promise<string> {
    for (const path of countedPaths(files))
      await this.root.publish(fenced(this.root, `${BASE}/${id}/${hash}/${path}`), files.get(path) as Uint8Array);
    return this.dir(id, hash);
  }

  async read(id: string, hash: string): Promise<FileSet | undefined> {
    const top = fenced(this.root, `${BASE}/${id}/${hash}`);
    if ((await this.root.lstat(top))?.kind !== 'directory') return undefined;
    const files = new Map<string, Uint8Array>();
    const visit = async (relative: string): Promise<void> => {
      for (const entry of await this.root.entries(
        fenced(this.root, `${BASE}/${id}/${hash}/${relative}`.replace(/\/$/u, '')),
      )) {
        if (entry.kind === 'directory') await visit(`${relative}${entry.name}/`);
        else if (entry.kind === 'file')
          files.set(
            `${relative}${entry.name}`,
            await this.root.readBytes(fenced(this.root, `${BASE}/${id}/${hash}/${relative}${entry.name}`)),
          );
      }
    };
    await visit('');
    return files;
  }

  async prune(id: string, keep?: string): Promise<void> {
    const folder = fenced(this.root, `${BASE}/${id}`);
    if (keep === undefined) {
      await this.root.remove(folder);
      return;
    }
    for (const entry of await this.root.entries(folder))
      if (entry.name !== keep) await this.root.remove(fenced(this.root, `${BASE}/${id}/${entry.name}`));
  }
}

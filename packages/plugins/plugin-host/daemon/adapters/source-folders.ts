import type { RootHandle } from '@ferretry/kernel/contract';
import { FOLDER_LIMITS, type FileSet, overLimit, plainRelativePath, SKIPPED_FOLDERS } from '../lib/files.ts';
import type { FolderRead, SourceFolders } from '../lib/ports.ts';
import { fenced } from './roots.ts';

/**
 * `$FY_HOME/plugins/<id>/`, read through the `plugin-sources` root: every call is fenced, no-follow and inside the one
 * folder, so a link in a plugin's folder can never make the daemon read a file outside it. A link is refused with a
 * sentence rather than followed. What is read here is only ever hashed and shown; it is run from the approved copy.
 */
export class RootSourceFolders implements SourceFolders {
  constructor(private readonly root: RootHandle) {}

  async ids(): Promise<readonly string[]> {
    const entries = await this.root.entries(fenced(this.root, ''));
    return entries
      .filter(entry => entry.kind === 'directory')
      .map(entry => entry.name)
      .sort();
  }

  /** Every file under a folder, one entry at a time, with what it takes to tell it changed. `undefined` when the folder is gone. */
  async #walk(
    id: string,
  ): Promise<
    | readonly { readonly path: string; readonly kind: string; readonly size: number; readonly modified: string }[]
    | undefined
  > {
    const top = await this.root.lstat(fenced(this.root, id));
    if (top?.kind !== 'directory') return undefined;
    const out: { path: string; kind: string; size: number; modified: string }[] = [];
    const visit = async (relative: string): Promise<void> => {
      for (const entry of await this.root.entries(fenced(this.root, `${id}/${relative}`.replace(/\/$/u, '')))) {
        const path = `${relative}${entry.name}`;
        if (entry.kind === 'directory') {
          if (!SKIPPED_FOLDERS.has(entry.name)) await visit(`${path}/`);
        } else out.push({ path, kind: entry.kind, size: entry.size, modified: entry.modified });
      }
    };
    await visit('');
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  async mark(id: string): Promise<string | undefined> {
    const files = await this.#walk(id);
    return files?.map(file => `${file.path}:${file.kind}:${String(file.size)}:${file.modified}`).join('\n');
  }

  async read(id: string): Promise<FolderRead | undefined> {
    const walked = await this.#walk(id);
    if (walked === undefined) return undefined;
    const link = walked.find(file => file.kind !== 'file');
    if (link !== undefined)
      return { ok: false, reason: `${link.path} is a link or special file; a plugin folder holds plain files only` };
    const odd = walked.find(file => !plainRelativePath(file.path));
    if (odd !== undefined) return { ok: false, reason: `${odd.path} is not a plain file name` };
    const tooBig = overLimit(
      walked.length,
      Math.max(0, ...walked.map(file => file.size)),
      walked.reduce((sum, file) => sum + file.size, 0),
    );
    if (tooBig !== undefined) return { ok: false, reason: tooBig };
    const files = new Map<string, Uint8Array>();
    for (const file of walked)
      files.set(file.path, await this.root.readBytes(fenced(this.root, `${id}/${file.path}`), FOLDER_LIMITS.fileBytes));
    return { ok: true, files: files as FileSet };
  }

  async create(id: string, files: FileSet): Promise<boolean> {
    if ((await this.root.lstat(fenced(this.root, id))) !== undefined) return false;
    for (const [path, bytes] of files) {
      const published = await this.root.publish(fenced(this.root, `${id}/${path}`), bytes, { exclusive: true });
      if (published.outcome === 'exists') return false;
    }
    return true;
  }

  async writeGenerated(id: string, name: string, text: string): Promise<void> {
    await this.root.writeText(fenced(this.root, `${id}/${name}`), text);
  }

  async remove(id: string): Promise<void> {
    await this.root.remove(fenced(this.root, id));
  }
}

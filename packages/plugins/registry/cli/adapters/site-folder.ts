import { lstat, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SiteFolderEntry } from '../../contract/site-folder.ts';
import type { ISiteFolder } from '../lib/site/ports.ts';

const errno = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

/**
 * The folder a site is written into, on this machine. It lists what is there without following a link (a link is named, so
 * the plan can refuse it), reads a file only when it is a plain file of reasonable size, and makes folders one level at a
 * time. It deletes nothing and writes no file: the writer does, one file at a time.
 */
export class SiteFolder implements ISiteFolder {
  async view(path: string) {
    const root = await lstat(path).catch((error: unknown) => {
      if (errno(error) === 'ENOENT') return undefined;
      throw error;
    });
    if (root === undefined) return { exists: false, entries: [], textOf: async () => undefined };
    if (root.isSymbolicLink()) throw new Error(`${path} is a link, and a link is never followed`);
    if (!root.isDirectory()) throw new Error(`${path} is not a folder`);
    const entries: SiteFolderEntry[] = [];
    const walk = async (relative: string, depth: number): Promise<void> => {
      for (const name of await readdir(join(path, relative))) {
        const at = relative === '' ? name : `${relative}/${name}`;
        const found = await lstat(join(path, at));
        const kind = found.isSymbolicLink() ? 'link' : found.isDirectory() ? 'dir' : 'file';
        entries.push({ path: at, kind });
        // A repository's insides are not this feature's business; two levels are all a site has.
        if (kind === 'dir' && name !== '.git' && depth < 2) await walk(at, depth + 1);
      }
    };
    await walk('', 1);
    return {
      exists: true,
      entries,
      textOf: async (relative: string) => {
        const found = await lstat(join(path, relative)).catch(() => undefined);
        if (found === undefined || !found.isFile() || found.size > MAX_FILE_BYTES) return undefined;
        return await readFile(join(path, relative), 'utf8');
      },
    };
  }

  async ensure(path: string): Promise<void> {
    const found = await lstat(path).catch((error: unknown) => {
      if (errno(error) === 'ENOENT') return undefined;
      throw error;
    });
    if (found === undefined) {
      await mkdir(path, { recursive: true });
      return;
    }
    if (found.isSymbolicLink() || !found.isDirectory())
      throw new Error(`${path} is not a plain folder, so nothing is written there`);
  }
}

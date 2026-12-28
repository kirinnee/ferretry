import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { DesignDisk, DesignFolder } from '../lib/design-commands.ts';
import type { FolderFile } from '../lib/design-folder.ts';

const MAX_DEPTH = 5;
/** More files than a design can hold, so a wrong folder (a home folder, a repository) is named and not walked. */
const MAX_FILES = 2_000;

const errno = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;
const lookAt = async (path: string) =>
  await lstat(path).catch((error: unknown) => {
    if (errno(error) === 'ENOENT') return undefined;
    throw error;
  });

/** A design's folder on this computer. A link is never followed, hidden files are left out, and nothing that exists is ever written over. */
export class NodeDesignDisk implements DesignDisk {
  async folder(path: string): Promise<DesignFolder | { readonly refused: string }> {
    const root = await lookAt(path);
    if (root === undefined) return { refused: `there is no folder ${path}` };
    if (!root.isDirectory()) return { refused: `${path} is no folder` };
    const files: FolderFile[] = [];
    const walk = async (relative: string, depth: number): Promise<string | undefined> => {
      for (const entry of await readdir(join(path, relative), { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const at = relative === '' ? entry.name : `${relative}/${entry.name}`;
        if (entry.isSymbolicLink()) return `${at} is a link: put the file itself there`;
        if (entry.isDirectory()) {
          if (depth >= MAX_DEPTH) return `${at} is too deep for a design`;
          const refused = await walk(at, depth + 1);
          if (refused !== undefined) return refused;
        } else if (entry.isFile()) {
          if (files.length >= MAX_FILES)
            return `${path} holds more than ${String(MAX_FILES)} files: name the design’s own folder`;
          files.push({ path: at, bytes: (await lstat(join(path, at))).size });
        }
      }
      return undefined;
    };
    const refused = await walk('', 1);
    if (refused !== undefined) return { refused };
    return { files, read: async relative => new Uint8Array(await readFile(join(path, relative))) };
  }

  async emptyFolder(path: string): Promise<string | undefined> {
    const root = await lookAt(path);
    if (root === undefined) {
      await mkdir(path, { recursive: true });
      return undefined;
    }
    if (!root.isDirectory()) return `${path} is there already and is no folder`;
    return (await readdir(path)).length === 0
      ? undefined
      : `${path} is not empty: name a new folder, so nothing of yours is written over`;
  }

  async write(folder: string, relative: string, bytes: Uint8Array): Promise<void> {
    const at = join(folder, relative);
    await mkdir(dirname(at), { recursive: true });
    await writeFile(at, bytes, { flag: 'wx' });
  }
}

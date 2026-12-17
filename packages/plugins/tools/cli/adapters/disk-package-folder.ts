import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_SKILL_BYTES, MAX_SKILL_FILE_BYTES, MAX_SKILL_FILES, type SkillFile } from '../../contract/index.ts';
import type { PackageFolder } from '../lib/package-folder.ts';

const MAX_DEPTH = 8;

/** A package folder on this machine's disk. A link is never followed and a file too big is refused, so what is sent is what was read. */
export class DiskPackageFolder implements PackageFolder {
  async isFolder(path: string): Promise<boolean> {
    return (await lstat(path).catch(() => undefined))?.isDirectory() === true;
  }

  async text(path: string): Promise<string | undefined> {
    const found = await lstat(path).catch(() => undefined);
    if (found === undefined || !found.isFile()) return undefined;
    return await readFile(path, 'utf8').catch(() => undefined);
  }

  async files(folder: string): Promise<{ readonly files: readonly SkillFile[] } | { readonly refused: string }> {
    const files: SkillFile[] = [];
    let total = 0;
    const walk = async (relative: string, depth: number): Promise<string | undefined> => {
      if (depth > MAX_DEPTH) return `${relative} is nested too deep for a skill`;
      const entries = await readdir(join(folder, relative), { withFileTypes: true }).catch(() => undefined);
      if (entries === undefined) return `${relative === '' ? folder : relative} cannot be read`;
      for (const entry of entries.toSorted((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      )) {
        if (entry.name.startsWith('.')) continue; // .DS_Store, .git and the like are never part of a skill
        const path = relative === '' ? entry.name : `${relative}/${entry.name}`;
        if (entry.isSymbolicLink()) return `${path} is a link, and a skill holds plain files only`;
        if (entry.isDirectory()) {
          const refused = await walk(path, depth + 1);
          if (refused !== undefined) return refused;
        } else if (entry.isFile()) {
          if (files.length >= MAX_SKILL_FILES) return `the skill holds more than ${String(MAX_SKILL_FILES)} files`;
          const content = await readFile(join(folder, path), 'utf8').catch(() => undefined);
          if (content === undefined) return `${path} cannot be read`;
          const bytes = Buffer.byteLength(content);
          total += bytes;
          if (bytes > MAX_SKILL_FILE_BYTES || total > MAX_SKILL_BYTES)
            return `${path} makes the skill larger than a skill may be`;
          files.push({ path, content });
        } else return `${path} is not a plain file`;
      }
      return undefined;
    };
    const refused = await walk('', 0);
    return refused === undefined ? { files } : { refused };
  }
}

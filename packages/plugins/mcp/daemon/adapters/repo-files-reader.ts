/**
 * A ferret's repository harness files — `.claude/settings.json`, `.claude/settings.local.json` (in its folder and in the main
 * checkout of a linked worktree), the plain files of its folder its commands name, and the `.codex/rules/*.rules` — read
 * and Kiro's executable `.kiro/` configuration, through the ferret's own `work` root (the main checkout, which is outside it, through the kernel's `imports` root scoped to
 * that folder, and only the two settings names), which resolves links before every read and refuses one that leaves the folder, a device
 * file and a name outside the fence. Read-only. FAIL CLOSED: a file that is there and cannot be read the way the harness reads it
 * (a link, not a regular file, too large, not JSON, a folder inside the rules folder) is {@link McpDocumentUnreadable}, never taken
 * for an empty one, because the harness would still read it.
 */
import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import { CLAUDE_SETTINGS_FILES, CODEX_RULES_DIRECTORY } from '../lib/repo-files/surface.ts';
import type { RepoFilesReader } from '../lib/repo-files/service.ts';
import { McpDocumentUnreadable } from '../lib/inventory/service.ts';
import type { FerretRoot } from './project-files.ts';
import { unreadableDocument } from './harness-documents.ts';

/** Larger than any real settings file or rule file. */
const MAX_BYTES = 1024 * 1024;
const RULES_SUFFIX = '.rules';
/** More rule files than any repository has: a folder of thousands is refused rather than read. */
const MAX_RULE_FILES = 256;

export class RootRepoFilesReader implements RepoFilesReader {
  /**
   * `open(ferret, folder)` is the ferret's `work` root and the folder it is rooted at; `outside(folder)` is a read-only root
   * scoped to a folder that is NOT the ferret's (the main checkout), anchored at it.
   */
  constructor(
    private readonly open: (ferret: string, folder: string) => FerretRoot,
    private readonly outside: (folder: string) => RootHandle,
  ) {}

  async json(ferret: string, folder: string, relative: string, outside?: string): Promise<unknown> {
    const base = (outside ?? folder).replace(/\/+$/u, '');
    const path = `${base}/${relative}`;
    try {
      // The only names read anywhere but the ferret's own folder: Claude's two settings files, never a path with a step in it.
      if (outside !== undefined && !CLAUDE_SETTINGS_FILES.includes(relative))
        throw new McpDocumentUnreadable(`${path} is not a settings file Ferretry reads.`);
      const held = outside === undefined ? this.open(ferret, folder) : { root: this.outside(base), base };
      const resolved = this.#resolve(held, base, relative, path);
      const text = await this.#text(held.root, resolved, path);
      if (text === undefined || text.trim() === '') return null;
      try {
        return JSON.parse(text);
      } catch {
        // The parser's message can quote the document.
        throw new McpDocumentUnreadable(`${path} is not valid JSON.`);
      }
    } catch (error) {
      throw unreadableDocument(path, error);
    }
  }

  async file(ferret: string, folder: string, relative: string): Promise<string | null> {
    const path = `${folder.replace(/\/+$/u, '')}/${relative}`;
    try {
      if (relative.startsWith('/') || relative.split('/').some(part => part === '' || part === '.' || part === '..'))
        throw new McpDocumentUnreadable(`${path} is not a path inside the folder.`);
      const held = this.open(ferret, folder);
      return (await this.#text(held.root, this.#resolve(held, folder, relative, path), path)) ?? null;
    } catch (error) {
      throw unreadableDocument(path, error);
    }
  }

  async rules(ferret: string, folder: string): Promise<readonly { readonly name: string; readonly text: string }[]> {
    return await this.#files(ferret, folder, CODEX_RULES_DIRECTORY, [RULES_SUFFIX]);
  }

  async documents(
    ferret: string,
    folder: string,
    directory: string,
    suffixes: readonly string[] = ['.json', '.md'],
  ): Promise<readonly { file: string; document: unknown }[]> {
    const files = await this.#files(ferret, folder, directory, suffixes);
    return await Promise.all(
      files.map(async ({ name, text }) => ({
        file: directory + '/' + name,
        document: name.endsWith('.json') ? await this.json(ferret, folder, directory + '/' + name) : text,
      })),
    );
  }

  async #files(
    ferret: string,
    folder: string,
    relative: string,
    suffixes: readonly string[],
  ): Promise<readonly { name: string; text: string }[]> {
    const directory = folder.replace(/\/+$/u, '') + '/' + relative;
    try {
      const held = this.open(ferret, folder);
      const at = this.#resolve(held, folder, relative, directory);
      const leaf = await held.root.lstat(at);
      if (leaf === undefined) return [];
      if (leaf.kind === 'symlink') throw new McpDocumentUnreadable(`${directory} is a link.`);
      if (leaf.kind !== 'directory') throw new McpDocumentUnreadable(`${directory} is not a folder.`);
      const listed = (await held.root.entries(at, { strict: true })).filter(entry =>
        suffixes.some(suffix => entry.name.endsWith(suffix)),
      );
      if (listed.length > MAX_RULE_FILES) throw new McpDocumentUnreadable(`${directory} holds too many rule files.`);
      const files: { name: string; text: string }[] = [];
      for (const entry of [...listed].sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const file = `${directory}/${entry.name}`;
        const resolved = this.#resolve(held, folder, `${relative}/${entry.name}`, file);
        files.push({ name: entry.name, text: (await this.#text(held.root, resolved, file)) ?? '' });
      }
      return files;
    } catch (error) {
      throw unreadableDocument(directory, error);
    }
  }

  #resolve(held: FerretRoot, folder: string, relative: string, path: string): FencedPath {
    const base = held.base.replace(/\/+$/u, '');
    const inside = folder.replace(/\/+$/u, '');
    if (inside !== base && !inside.startsWith(`${base}/`))
      throw new McpDocumentUnreadable(`${path} is outside the ferret's folder.`);
    const within = inside === base ? relative : `${inside.slice(base.length + 1)}/${relative}`;
    const resolved = held.root.resolve(within);
    if (!resolved.ok) throw new McpDocumentUnreadable(`${path} is outside what Ferretry may read.`);
    return resolved.value;
  }

  /** The text of a regular file, `undefined` when it is not there; a link, a non-file and a big file are refused. */
  async #text(root: RootHandle, resolved: FencedPath, path: string): Promise<string | undefined> {
    const leaf = await root.lstat(resolved);
    if (leaf === undefined) return undefined;
    if (leaf.kind === 'symlink') throw new McpDocumentUnreadable(`${path} is a link.`);
    if (leaf.kind !== 'file') throw new McpDocumentUnreadable(`${path} is not a regular file.`);
    if (leaf.size > MAX_BYTES) throw new McpDocumentUnreadable(`${path} is too large to read.`);
    return await root.readText(resolved, MAX_BYTES);
  }
}

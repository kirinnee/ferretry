/**
 * A project's own Claude settings (`<root>/.claude/settings.json` and `settings.local.json`), through the kernel's
 * `project-files` root scoped to ONE folder: the root refuses `..`, a link at any level of the name (inside the project
 * or out), a device file and every name this plugin's manifest did not declare, so a slip here cannot reach another file.
 *
 * READ: the servers those documents approve or deny (`enabledMcpjsonServers`, `disabledMcpjsonServers`,
 * `enableAllProjectMcpServers`), as Claude merges them with the home's. FAIL CLOSED like the home read: a document that is
 * there and cannot be read (a link, not a regular file, too large, not JSON) is `unreadable`; one that is not there, or a
 * folder that cannot be scoped at all, is read as holding nothing. No answer quotes a document.
 *
 * WRITE (a person's Approve): only at a folder the daemon KNOWS (a registered project or a live managed worktree, asked
 * again on every call), whatever the caller says; adds ONE name to `enabledMcpjsonServers` of `settings.local.json` and keeps every other key
 * and the file's own indent. The folder and the file are made when missing (the file exclusively, so two first approvals
 * cannot both win). A file that is not a JSON object, a key that is not a list of names, a server the project DISABLES and
 * a link are refused with nothing written. It never touches a home's `.claude.json`.
 */
import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import type { ProjectServerApproveRequest, ProjectServerApproveResult } from '../../contract/index.ts';
import { type ClaudeApprovalKeys, claudeApprovalKeys } from './project-approvals.ts';

const SETTINGS = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';
const FOLDER = '.claude';
/** Larger than any real settings file. */
const MAX_BYTES = 1024 * 1024;
const NAME_LIMIT = 256;

export type ProjectSettingsRead =
  | { readonly state: 'read'; readonly keys: readonly ClaudeApprovalKeys[] }
  | { readonly state: 'unreadable'; readonly reason: string };

type Document =
  | { readonly kind: 'none' }
  | { readonly kind: 'json'; readonly value: Record<string, unknown>; readonly indent: string }
  | { readonly kind: 'refused'; readonly reason: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The indent a JSON text uses, so a rewrite keeps it: its first indented line's whitespace, else two spaces. */
const indentOf = (text: string): string => /\n([ \t]+)\S/u.exec(text)?.[1] ?? '  ';

const codeOf = (error: unknown): string | undefined => (error as { code?: string } | undefined)?.code;

export class ClaudeProjectSettings {
  /**
   * `open(root)`: the `project-files` root scoped to (and anchored at) that folder. `known()`: the folders a write may land
   * in (registered projects and live managed worktrees), read afresh each time.
   */
  constructor(
    private readonly open: (root: string) => RootHandle,
    private readonly known: () => Promise<readonly string[]>,
  ) {}

  async read(root: string): Promise<ProjectSettingsRead> {
    const handle = this.#handle(root);
    // A folder the kernel will not scope (not a folder, not absolute, gone) has no project settings to read: the approval
    // read goes on without them, as for a project with none. A document that IS there and cannot be read still fails closed.
    if (handle === undefined) return { state: 'read', keys: [] };
    const keys: ClaudeApprovalKeys[] = [];
    for (const name of [SETTINGS, LOCAL]) {
      const document = await this.#document(handle, name);
      if (document.kind === 'refused') return { state: 'unreadable', reason: document.reason };
      if (document.kind === 'json') keys.push(claudeApprovalKeys(document.value));
    }
    return { state: 'read', keys };
  }

  async approve(request: ProjectServerApproveRequest): Promise<ProjectServerApproveResult> {
    const { root, name } = request;
    if (name === '' || name.length > NAME_LIMIT || /[\p{Cc}]/u.test(name))
      return { state: 'refused', reason: 'That is not a server name.' };
    const trimmed = root.replace(/(?<=.)\/+$/u, '');
    if (!(await this.known()).some(folder => folder.replace(/(?<=.)\/+$/u, '') === trimmed))
      return {
        state: 'refused',
        reason: `${root} is not a project or worktree Ferretry knows, so nothing is written there.`,
      };
    const handle = this.#handle(root);
    if (handle === undefined)
      return { state: 'refused', reason: `${root} is not a folder Ferretry may write a project setting in.` };
    const resolved = handle.resolve(LOCAL);
    if (!resolved.ok) return { state: 'refused', reason: `${LOCAL} cannot be reached.` };
    try {
      // The project's own settings may already turn the server off: a deny wins, so this one key could not approve it.
      for (const other of [SETTINGS]) {
        const document = await this.#document(handle, other);
        if (document.kind === 'refused') return { state: 'refused', reason: document.reason };
        if (document.kind === 'json' && claudeApprovalKeys(document.value).disabled.includes(name))
          return {
            state: 'refused',
            reason: `${other} turns ${name} off for this project, so it cannot be approved here.`,
          };
      }
      const current = await this.#document(handle, LOCAL);
      if (current.kind === 'refused') return { state: 'refused', reason: current.reason };
      const value = current.kind === 'json' ? current.value : {};
      const enabled = value.enabledMcpjsonServers;
      if (enabled !== undefined && !(Array.isArray(enabled) && enabled.every(entry => typeof entry === 'string')))
        return {
          state: 'refused',
          reason: `enabledMcpjsonServers in ${LOCAL} is not a list of names, so it was left as it is.`,
        };
      if (claudeApprovalKeys(value).disabled.includes(name))
        return {
          state: 'refused',
          reason: `${LOCAL} turns ${name} off for this project, so it cannot be approved here.`,
        };
      if (Array.isArray(enabled) && enabled.includes(name)) return { state: 'approved', changed: false };
      // Built from entries so a server named `__proto__` is an array element, never a key.
      const next = { ...value, enabledMcpjsonServers: [...(Array.isArray(enabled) ? enabled : []), name] };
      const text = `${JSON.stringify(next, null, current.kind === 'json' ? current.indent : '  ')}\n`;
      const bytes = new TextEncoder().encode(text);
      if (current.kind === 'none') {
        const folder = handle.resolve(FOLDER);
        if (!folder.ok) return { state: 'refused', reason: `${FOLDER} cannot be reached.` };
        await handle.makeDirectory(folder.value, { mode: 0o755 });
        await handle.writeBytes(resolved.value, bytes, { mode: 0o644, exclusive: true });
      } else await handle.writeBytes(resolved.value, bytes, { replaceExisting: true });
      return { state: 'approved', changed: true };
    } catch (error) {
      const code = codeOf(error) ?? (error as { refusal?: string } | undefined)?.refusal;
      return {
        state: 'refused',
        reason: `${LOCAL} could not be written${code === undefined ? '' : ` (${code})`}; a link or a folder that leaves the project is never followed.`,
      };
    }
  }

  #handle(root: string): RootHandle | undefined {
    try {
      return this.open(root);
    } catch {
      return undefined;
    }
  }

  /** One settings document by its relative name; a link, a non-file, a big file and bad JSON are refused, a missing one is `none`. */
  async #document(handle: RootHandle, name: string): Promise<Document> {
    const refused = (why: string): Document => ({ kind: 'refused', reason: `${name} in the project ${why}.` });
    try {
      const path = handle.resolve(name);
      if (!path.ok) return refused('is outside what Ferretry may read');
      const resolved: FencedPath = path.value;
      const leaf = await handle.lstat(resolved);
      if (leaf === undefined) return { kind: 'none' };
      if (leaf.kind === 'symlink') return refused('is a link, so Ferretry will not read or replace it');
      if (leaf.kind !== 'file') return refused('is not a regular file');
      if (leaf.size > MAX_BYTES) return refused('is too large to read');
      const text = await handle.readText(resolved, MAX_BYTES);
      if (text.trim() === '') return { kind: 'none' };
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        // The parser's message can quote the document.
        return refused('is not valid JSON');
      }
      return isObject(value) ? { kind: 'json', value, indent: indentOf(text) } : refused('is not a JSON object');
    } catch (error) {
      const code = codeOf(error) ?? (error as { refusal?: string } | undefined)?.refusal;
      return refused(`could not be read${code === undefined ? '' : ` (${code})`}`);
    }
  }
}

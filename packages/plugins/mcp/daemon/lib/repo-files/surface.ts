/**
 * What a repository's own harness files would make the harness run or allow (docs/repo-trust.md). Pure: the parsed files in, the
 * entries a person is shown in, a digest and a "what changed" out. Nothing is read or written here.
 *
 * CLAUDE reads `<folder>/.claude/settings.json` and `<folder>/.claude/settings.local.json`. What there runs a command or changes
 * what a program starts with is gated: `hooks` (each handler), `env` (each variable), `statusLine`, and the helper commands
 * `apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `otelHeadersHelper`. Everything else in them (a model, an output style,
 * `permissions`) is not an entry: `permissions.allow` is a declared GAP (no flag turns a repository's allow list off without also
 * dropping its CLAUDE.md), and the rest does not run anything.
 *
 * CODEX reads `<folder>/.codex/rules/*.rules`: a rule that says `allow` lets a command run outside the sandbox, so each rule file is
 * an entry. A Codex repository's `.codex/hooks.json` is not: Codex runs a hook only after its own hook trust, which a ferret never
 * gives (docs/harness-dialogs.md), so it runs nothing here.
 *
 * KIRO's workspace MCP servers, standalone hook documents, agent execution settings, LSP startup and sandbox configuration are
 * reviewed too. Markdown agents are whole configuration documents; steering Markdown is instruction text and is not an entry.
 * See docs/repo-trust.md for the vendor references and exact inclusions.
 *
 * An entry reads the same however the file is spelled: entries are sorted, and the digest is over exactly their file, kind, label
 * and text, so anything the harness would read differently is a different digest.
 */
import { sha256Hex, type RepoFileEntry, type RepoFilesChanges } from '../../../contract/index.ts';
import { FAMILY_OF_KEY } from '@ferretry/core-ferrets/contract';
import { canonical } from '../catalog/digest.ts';

/** Repository execution files are independent of the transcript families core can read. */
const REPO_FILES_FAMILY_OF_KEY = {
  'claude-code': FAMILY_OF_KEY['claude-code'],
  codex: FAMILY_OF_KEY.codex,
  kiro: 'kiro',
} as const;
export type RepoFilesFamily = (typeof REPO_FILES_FAMILY_OF_KEY)[keyof typeof REPO_FILES_FAMILY_OF_KEY];
export const repoFilesFamilyOfKey = (key: string): RepoFilesFamily | undefined =>
  Object.hasOwn(REPO_FILES_FAMILY_OF_KEY, key)
    ? REPO_FILES_FAMILY_OF_KEY[key as keyof typeof REPO_FILES_FAMILY_OF_KEY]
    : undefined;

export const KIRO_SETTINGS_FILES = [
  '.kiro/settings/mcp.json',
  '.kiro/settings/lsp.json',
  '.kiro/settings/sandbox.json',
] as const;
export const KIRO_DOCUMENT_DIRECTORIES = [
  { directory: '.kiro/hooks', suffixes: ['.json'] },
  { directory: '.kiro/agents', suffixes: ['.json', '.md'] },
] as const;

/** Kiro's executable workspace configuration; steering Markdown is instruction text, never a registration. */
export function kiroEntries(file: string, document: unknown): readonly RepoFileEntry[] {
  if (typeof document === 'string' && file.endsWith('.md'))
    return [{ file, kind: 'rule', label: 'agent configuration', text: document }];
  if (!isRecord(document)) return [];
  if (file.startsWith('.kiro/hooks/')) return [{ file, kind: 'hook', label: 'hooks', text: textOf(document) }];
  if (file.endsWith('/lsp.json') || file.endsWith('/sandbox.json'))
    return [{ file, kind: 'command', label: 'startup configuration', text: textOf(document) }];
  const entries: RepoFileEntry[] = [];
  const servers = document.mcpServers;
  if (servers !== undefined && servers !== null) {
    if (!isRecord(servers)) entries.push({ file, kind: 'command', label: 'mcpServers', text: textOf(servers) });
    else
      for (const [name, value] of Object.entries(servers))
        entries.push({ file, kind: 'command', label: 'mcpServers.' + name, text: textOf(value) });
  }
  for (const key of [
    'hooks',
    'allowedTools',
    'tools',
    'excludedTools',
    'toolsSettings',
    'permissions',
    'includeMcpJson',
    'includePowers',
  ]) {
    const value = document[key];
    if (value !== undefined && value !== null)
      entries.push({ file, kind: key === 'hooks' ? 'hook' : 'rule', label: key, text: textOf(value) });
  }
  return entries;
}

/** Claude's settings files, relative to the ferret's folder: project, then local (local wins where Claude merges). */
export const CLAUDE_SETTINGS_FILES: readonly string[] = ['.claude/settings.json', '.claude/settings.local.json'];

/** The folder of Codex rule files, relative to the ferret's folder. */
export const CODEX_RULES_DIRECTORY = '.codex/rules';

/** Settings whose value is a command Claude runs. */
const COMMAND_SETTINGS: readonly string[] = [
  'apiKeyHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'otelHeadersHelper',
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A value as the text a person reads: a string as it is, anything else as canonical JSON. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : canonical(value));

/** One hook handler: its command when it has one, else the whole handler as data (a prompt or http hook). */
function handlerText(handler: unknown): string {
  return isRecord(handler) && typeof handler.command === 'string' ? handler.command : textOf(handler);
}

/** The entries of one Claude settings document (a parsed JSON object, or `null` for a file that is not there). */
export function claudeEntries(file: string, document: unknown): readonly RepoFileEntry[] {
  if (!isRecord(document)) return [];
  const entries: RepoFileEntry[] = [];
  const { hooks, env, statusLine } = document;
  if (hooks !== undefined && hooks !== null) {
    if (!isRecord(hooks)) entries.push({ file, kind: 'hook', label: 'hooks', text: textOf(hooks) });
    else
      for (const [event, groups] of Object.entries(hooks)) {
        if (!Array.isArray(groups)) {
          entries.push({ file, kind: 'hook', label: `hooks.${event}`, text: textOf(groups) });
          continue;
        }
        groups.forEach((group, at) => {
          const handlers = isRecord(group) && Array.isArray(group.hooks) ? group.hooks : undefined;
          if (handlers === undefined) {
            entries.push({ file, kind: 'hook', label: `hooks.${event}[${at}]`, text: textOf(group) });
            return;
          }
          const matcher = isRecord(group) && typeof group.matcher === 'string' ? ` · ${group.matcher}` : '';
          for (const [index, handler] of handlers.entries())
            entries.push({
              file,
              kind: 'hook',
              label: `hooks.${event}[${at}].hooks[${index}]${matcher}`,
              text: handlerText(handler),
            });
        });
      }
  }
  if (env !== undefined && env !== null) {
    if (!isRecord(env)) entries.push({ file, kind: 'env', label: 'env', text: textOf(env) });
    else
      for (const [name, value] of Object.entries(env))
        entries.push({ file, kind: 'env', label: `env.${name}`, text: textOf(value) });
  }
  if (statusLine !== undefined && statusLine !== null)
    entries.push({
      file,
      kind: 'command',
      label: 'statusLine',
      text: isRecord(statusLine) && typeof statusLine.command === 'string' ? statusLine.command : textOf(statusLine),
    });
  for (const key of COMMAND_SETTINGS) {
    const value = document[key];
    if (value !== undefined && value !== null) entries.push({ file, kind: 'command', label: key, text: textOf(value) });
  }
  return entries;
}

/** The entries of Codex's rule files: each file, whole, by its name (a rule's whole point is what it matches and allows). */
export function codexEntries(files: readonly { readonly name: string; readonly text: string }[]): RepoFileEntry[] {
  return files.map(({ name, text }) => ({
    file: `${CODEX_RULES_DIRECTORY}/${name}`,
    kind: 'rule' as const,
    label: name,
    text,
  }));
}

const order = (a: RepoFileEntry, b: RepoFileEntry): number =>
  a.file === b.file ? (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) : a.file < b.file ? -1 : 1;

/** Entries in the one order a digest and a person read them in. */
export const sorted = (entries: readonly RepoFileEntry[]): readonly RepoFileEntry[] => [...entries].sort(order);

/** The SHA-256 an approval is keyed to: over exactly the entries (file, kind, label and text), in their one order. */
export const entriesDigest = (entries: readonly RepoFileEntry[]): string =>
  sha256Hex(canonical(sorted(entries).map(({ file, kind, label, text }) => ({ file, kind, label, text }))));

const identity = (entry: RepoFileEntry): string => `${entry.file}\n${entry.kind}\n${entry.label}`;

/** What differs between the approved entries and the entries now: added, removed, and the same place with other text. */
export function entryChanges(approved: readonly RepoFileEntry[], now: readonly RepoFileEntry[]): RepoFilesChanges {
  const before = new Map(approved.map(entry => [identity(entry), entry]));
  const after = new Map(now.map(entry => [identity(entry), entry]));
  return {
    added: now.filter(entry => !before.has(identity(entry))),
    removed: approved.filter(entry => !after.has(identity(entry))),
    changed: now.flatMap(entry => {
      const was = before.get(identity(entry));
      return was !== undefined && was.text !== entry.text ? [{ before: was, after: entry }] : [];
    }),
  };
}

/** The files an entry list names, in order, once each. */
export const filesOf = (entries: readonly RepoFileEntry[]): readonly string[] => [
  ...new Set(sorted(entries).map(entry => entry.file)),
];

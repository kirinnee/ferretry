/**
 * What a repository's own harness files would make the harness run or allow (docs/repo-trust.md). Pure: the parsed files in, the
 * entries a person is shown in, a digest and a "what changed" out. Nothing is read or written here.
 *
 * CLAUDE reads, MEASURED on 2.1.327 (`tests/integration/repo-files-real.test.ts`), three project files: the working folder's
 * `.claude/settings.json` and `.claude/settings.local.json`, and the `.claude/settings.local.json` of the MAIN checkout (the
 * git common directory's work tree: the folder itself in an ordinary clone, another folder for a linked worktree), the last one
 * winning. A settings file of the git root a ferret works below is NOT read. What there runs a command or changes what a program
 * starts with is gated: `hooks` (each handler), `env` (each variable), `statusLine`, and the helper commands `apiKeyHelper`,
 * `awsAuthRefresh`, `awsCredentialExport`, `otelHeadersHelper`. Everything else in them (a model, `permissions`) is not an entry,
 * but the launch is pinned to the very documents read here (`./service.ts`), so nothing it carries is read twice.
 *
 * Each hook handler and the status line is an entry with its WHOLE structure (type, command, arguments, shell, timeout, matcher,
 * every key): a command that stays the same while an option changes is another entry. A script of the repository one of those
 * commands runs by path is an entry of its own, with its content, so editing it asks again.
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
import {
  sha256Hex,
  type RepoFileBaseline,
  type RepoFileEntry,
  type RepoFileRef,
  type RepoFilesChanges,
} from '../../../contract/index.ts';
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

/** Where one of Claude's project settings files is: in the working folder, or in the main checkout. */
export interface ClaudeSettingsSource {
  /** The name an entry carries as its file. */
  readonly file: string;
  /** The path relative to the folder it is read in. */
  readonly relative: string;
  readonly folder: 'work' | 'main';
}

/**
 * The effective project sources, LOWEST precedence first (the order Claude merges them in, measured: the main checkout's local
 * file beat the working folder's, which beat its project file). The main checkout's is the same file as the work folder's when
 * the two are one folder, and is then read once.
 */
export const CLAUDE_SETTINGS_SOURCES: readonly ClaudeSettingsSource[] = [
  { file: '.claude/settings.json', relative: '.claude/settings.json', folder: 'work' },
  { file: '.claude/settings.local.json', relative: '.claude/settings.local.json', folder: 'work' },
  { file: '.claude/settings.local.json (main checkout)', relative: '.claude/settings.local.json', folder: 'main' },
];

/** The names a Claude settings read may ask for in ANY folder: the whole of what the adapter lets through. */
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

/**
 * Settings that change HOW an approved hook runs, so a repository that rewrites one under the same hook is another digest: the
 * environment variables an HTTP hook may send, the URLs it may call, and the switch that turns every hook off (the ferret's own
 * signal and compaction hooks included). A `disableAllHooks` of `false` is Claude's default and says nothing.
 */
const HOOK_SETTINGS: readonly string[] = ['httpHookAllowedEnvVars', 'allowedHttpHookUrls', 'disableAllHooks'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A value as the text a person reads: a string as it is, anything else as canonical JSON. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : canonical(value));

/**
 * What a command handler (or the status line) says as text: the command alone when it is nothing but `{type: "command", command}`
 * (so the plain case reads as the command), otherwise the WHOLE structure as canonical JSON.
 */
function structureText(value: unknown, extra: Record<string, unknown> = {}): string {
  if (typeof value === 'string' && Object.keys(extra).length === 0) return value;
  if (
    isRecord(value) &&
    typeof value.command === 'string' &&
    (value.type === undefined || value.type === 'command') &&
    Object.keys(value).every(key => key === 'type' || key === 'command') &&
    Object.keys(extra).length === 0
  )
    return value.command;
  return canonical(Object.keys(extra).length === 0 ? value : { group: extra, handler: value });
}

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
          const { hooks: _handlers, matcher, ...rest } = group as Record<string, unknown>;
          const shown = typeof matcher === 'string' ? ` · ${matcher}` : '';
          for (const [index, handler] of handlers.entries())
            entries.push({
              file,
              kind: 'hook',
              label: `hooks.${event}[${at}].hooks[${index}]${shown}`,
              text: structureText(
                handler,
                matcher === undefined || typeof matcher === 'string' ? rest : { ...rest, matcher },
              ),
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
    entries.push({ file, kind: 'command', label: 'statusLine', text: structureText(statusLine) });
  for (const key of COMMAND_SETTINGS) {
    const value = document[key];
    if (value !== undefined && value !== null) entries.push({ file, kind: 'command', label: key, text: textOf(value) });
  }
  for (const key of HOOK_SETTINGS) {
    const value = document[key];
    if (value !== undefined && value !== null && value !== false)
      entries.push({ file, kind: 'hook', label: key, text: textOf(value) });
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

/** The command an entry runs: a hook handler's or the status line's `command`, a helper's text; none for the rest. */
export function commandOf(entry: RepoFileEntry): string | undefined {
  if (entry.kind !== 'hook' && entry.kind !== 'command') return undefined;
  if (!entry.text.startsWith('{')) return entry.text;
  try {
    const parsed: unknown = JSON.parse(entry.text);
    if (!isRecord(parsed)) return entry.text;
    const handler = isRecord(parsed.handler) ? parsed.handler : parsed;
    return typeof handler.command === 'string' ? handler.command : undefined;
  } catch {
    return entry.text;
  }
}

const MOST_SCRIPTS = 16;
const SCRIPT_WORD = /^[\w@%+,.:/-]+$/u;
const SCRIPT_SUFFIX = /\.(?:sh|bash|zsh|js|mjs|cjs|ts|py|rb|pl|php)$/u;
const PROJECT_DIR = /["']?(?:\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR)["']?\/?/gu;

/**
 * The files of the repository a command names by path (relative to `folder`, with no `..`): a word that has a `/` or a script
 * suffix, after `$CLAUDE_PROJECT_DIR` and the folder's own path are read as the folder. At most 16, sorted. A command that reaches
 * a script some other way (a package script, an import inside a script) is not followed: a declared GAP (docs/repo-trust.md).
 */
export function scriptReferences(command: string, folder: string): readonly string[] {
  const root = folder.replace(/\/+$/u, '');
  const found = new Set<string>();
  const cleaned = command.replaceAll(PROJECT_DIR, './').replaceAll(`${root}/`, './');
  for (const word of cleaned.split(/[\s;&|()<>"'`]+/u)) {
    if (word === '' || !SCRIPT_WORD.test(word) || word.startsWith('/') || word.startsWith('~')) continue;
    const path = word.replace(/^(?:\.\/)+/u, '');
    if (path === '' || path.split('/').some(part => part === '..' || part === '.' || part === '')) continue;
    if (path.includes('/') || SCRIPT_SUFFIX.test(path)) found.add(path);
  }
  return [...found].sort().slice(0, MOST_SCRIPTS);
}

/** A script's text as an entry: the whole content when it is short, else its SHA-256 and the start (the hash is what the digest binds). */
export function scriptEntry(path: string, content: string): RepoFileEntry {
  const text =
    content.length <= 8_000
      ? content
      : `sha256:${sha256Hex(content)}\n${content.slice(0, 4_000)}\n… (${content.length} characters in all)`;
  return { file: path, kind: 'script', label: path, text };
}

const order = (a: RepoFileEntry, b: RepoFileEntry): number =>
  a.file === b.file ? (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) : a.file < b.file ? -1 : 1;

/** Entries in the one order a digest and a person read them in. */
export const sorted = (entries: readonly RepoFileEntry[]): readonly RepoFileEntry[] => [...entries].sort(order);

/** The SHA-256 an approval is keyed to: over exactly the entries (file, kind, label and text), in their one order. */
export const entriesDigest = (entries: readonly RepoFileEntry[]): string =>
  sha256Hex(canonical(sorted(entries).map(({ file, kind, label, text }) => ({ file, kind, label, text }))));

/** The scrubbed baseline an approval keeps: where each entry is and a SHA-256 of what it said, never what it said. */
export const baselineOf = (entries: readonly RepoFileEntry[]): readonly RepoFileBaseline[] =>
  sorted(entries).map(({ file, kind, label, text }) => ({ file, kind, label, fingerprint: sha256Hex(text) }));

const identity = (entry: RepoFileRef): string => `${entry.file}\n${entry.kind}\n${entry.label}`;

/** What differs between the approved baseline and the entries now: added, gone, and the same place with other text. */
export function entryChanges(approved: readonly RepoFileBaseline[], now: readonly RepoFileEntry[]): RepoFilesChanges {
  const before = new Map(approved.map(entry => [identity(entry), entry]));
  const after = new Set(now.map(identity));
  return {
    added: now.filter(entry => !before.has(identity(entry))),
    removed: approved
      .filter(entry => !after.has(identity(entry)))
      .map(({ file, kind, label }) => ({ file, kind, label })),
    changed: now.filter(entry => {
      const was = before.get(identity(entry));
      return was !== undefined && was.fingerprint !== sha256Hex(entry.text);
    }),
  };
}

/** The files an entry list names, in order, once each. */
export const filesOf = (entries: readonly RepoFileEntry[]): readonly string[] => [
  ...new Set(sorted(entries).map(entry => entry.file)),
];

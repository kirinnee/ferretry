/**
 * THE OTHER DOMAINS' FILES, AS DATA (plan step 2, "one Settings screen that shows every domain's file for the project").
 * No React, no calls: which domains keep a file for a project, what that file is called, how its reading becomes one line,
 * and where the person goes to change it.
 *
 * Each domain stays the OWNER of its file. Projects only reads it (through the owner's own route) and either shows the
 * owner's own control or points at the owner's screen; it never writes another domain's file. A domain with no file for
 * a project is not listed here ({@link DOMAINS_WITHOUT_A_PROJECT_FILE} says so out loud instead).
 */
import { z } from 'zod';

/** The domains that keep a per-project file today, in the order the screen draws them. */
export const DOMAIN_FILE_IDS = ['loops', 'pulls', 'board'] as const;
export type DomainFileId = (typeof DOMAIN_FILE_IDS)[number];

/** How the owner changes the file: with their own control drawn here, from a screen of theirs, or only as a file. */
type DomainEditor = 'embedded' | 'screen' | 'file';

export interface DomainFile {
  readonly id: DomainFileId;
  /** The plugin id: a domain not offered on the daemon is hidden. */
  readonly plugin: string;
  readonly title: string;
  readonly editor: DomainEditor;
  /** The file's place under the machine's state or config, as its owner names it. */
  readonly file: (projectId: string) => string;
  /** One line, for a phone's folded panel, before anything is read. */
  readonly blurb: string;
}

export const DOMAIN_FILES: Readonly<Record<DomainFileId, DomainFile>> = {
  loops: {
    id: 'loops',
    plugin: 'loops',
    title: 'Loops',
    editor: 'file',
    file: projectId => `config/loop-projects/${projectId}.yaml`,
    blurb: 'Loop and review rules',
  },
  pulls: {
    id: 'pulls',
    plugin: 'pulls',
    title: 'PR alerts',
    editor: 'screen',
    file: projectId => `config/pulls.yaml · projects.${projectId}`,
    blurb: 'Watching and alerts',
  },
  board: {
    id: 'board',
    plugin: 'board',
    title: 'Board',
    editor: 'embedded',
    file: projectId => `state/board/boards/${projectId}.json`,
    blurb: 'Use the board, lanes',
  },
};

/**
 * Domains with NO per-project file today. They are listed, not given one: a file is a domain's to introduce, and a panel
 * here would be a promise nobody keeps. Said on the screen so a missing panel is a known absence, not a bug.
 */
export const DOMAINS_WITHOUT_A_PROJECT_FILE = ['Warden', 'Secrets', 'Tools', 'Skills', 'MCP'] as const;

export const NO_PROJECT_FILE_LINE = `Not kept per project yet: ${DOMAINS_WITHOUT_A_PROJECT_FILE.join(', ')}.`;

export const OWNER_LINE = 'Each file belongs to the domain named here. Projects only shows it; it never writes it.';

// ─── what each reading says ──────────────────────────────────────────────────────────────────────────────────────

/** One config file as the config route answers it (the part drawn here). */
export const ConfigFileViewSchema = z.looseObject({ exists: z.boolean(), text: z.string() });
export type ConfigFileView = z.infer<typeof ConfigFileViewSchema>;

/** The names of the top-level keys a YAML text sets (comments and blank lines skipped). Plain `key:` lines only. */
export const topLevelKeys = (text: string): readonly string[] => {
  const keys: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):/u.exec(line);
    if (match !== null && !keys.includes(match[1] as string)) keys.push(match[1] as string);
  }
  return keys;
};

/** "Defaults apply" for no file or an empty one, else which rules the file sets. */
export const loopsSummary = (view: ConfigFileView): string => {
  const keys = view.exists ? topLevelKeys(view.text) : [];
  if (keys.length === 0) return 'No file yet. The defaults apply.';
  return `Sets ${keys.join(', ')}.`;
};

const WATCH_EVENT_WORDS: Readonly<Record<string, string>> = {
  ciFailed: 'CI failed',
  reviewRequested: 'review asked',
  changesRequested: 'changes requested',
  approved: 'approved',
  ciPassed: 'CI passed',
  comment: 'comments',
  closed: 'closed',
};

/** The fields of one project's row in Pulls' watch overview that this screen reads (the owner's schema is wider). */
const WatchRowSchema = z.looseObject({
  project: z.string().min(1),
  watch: z.boolean(),
  watchedBy: z.enum(['default', 'you']),
  notify: z.record(z.string(), z.boolean()),
});
export type WatchRow = z.infer<typeof WatchRowSchema>;

export const WatchOverviewViewSchema = z.looseObject({ projects: z.array(WatchRowSchema) });

/** The events a project's row alerts on, in words. */
export const alertWords = (row: WatchRow): readonly string[] =>
  Object.entries(row.notify)
    .filter(([, on]) => on)
    .map(([event]) => WATCH_EVENT_WORDS[event] ?? event);

/** "Watching · alerts: CI failed, approved" / "Not watched". `undefined` is a project the watcher does not list. */
export const pullsSummary = (row: WatchRow | undefined): string => {
  if (row === undefined) return 'Not watched: no GitHub account is linked yet.';
  const who = row.watchedBy === 'you' ? 'You chose this' : 'Default';
  if (!row.watch) return `Not watched. ${who}.`;
  const alerts = alertWords(row);
  return alerts.length === 0 ? `Watching, no alerts. ${who}.` : `Watching. Alerts: ${alerts.join(', ')}. ${who}.`;
};

/** The PRs & CI screen, where the watch and alert switches live (Pulls' address, the one Projects needs from it). */
export const pullsScreenPath = (daemon: string): string => `/d/${encodeURIComponent(daemon)}/pulls`;

/** Said under a file that has no screen of its owner's yet: where it can be changed. */
export const FILE_ONLY_LINE =
  'This domain has no screen for it yet. Change it under Settings › Files, or with fy config.';

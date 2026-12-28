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
export const DOMAIN_FILE_IDS = ['loops', 'tools', 'pulls', 'board'] as const;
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
    plugin: 'rounds',
    title: 'Loops',
    editor: 'file',
    file: projectId => `config/loop-projects/${projectId}.yaml`,
    blurb: 'Loop and review rules',
  },
  tools: {
    id: 'tools',
    plugin: 'tools',
    title: 'Tools',
    editor: 'file',
    file: projectId => `config/tool-installs/${projectId}.yaml`,
    blurb: 'Tools installed here',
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
export const DOMAINS_WITHOUT_A_PROJECT_FILE = ['Warden', 'Secrets', 'Skills'] as const;

export const NO_PROJECT_FILE_LINE = `Not kept per project yet: ${DOMAINS_WITHOUT_A_PROJECT_FILE.join(', ')}.`;

/** MCP is not listed above: it does keep per-project switches, but in the machine's shared catalog and not in a file of the project. */
export const MCP_LINE =
  "MCP keeps its per-project switches in the machine's shared catalog, not in a file of this project.";

export const OWNER_LINE = 'Each file belongs to the domain named here. Projects only shows it; it never writes it.';

// ─── what each reading says ──────────────────────────────────────────────────────────────────────────────────────

/** One diagnostic of a config answer (the part drawn here). */
const ConfigIssueSchema = z.looseObject({ message: z.string(), severity: z.string().optional() });

/**
 * One config file as the config route answers it (the part drawn here): whether it exists, the text it SHOWS, and how it
 * stands. `state` is `ok`, `invalid` (broken: its last good version stays in effect) or `pending` (a change waits for the
 * owner's yes); the diagnostics are the daemon's own sentences. An older answer with neither reads as `ok`.
 */
export const ConfigFileViewSchema = z.looseObject({
  exists: z.boolean(),
  text: z.string(),
  state: z.enum(['ok', 'invalid', 'pending']).default('ok'),
  issues: z.array(ConfigIssueSchema).default([]),
});
export type ConfigFileView = z.input<typeof ConfigFileViewSchema>;

/** The names of the top-level keys a YAML text sets (comments and blank lines skipped). Plain `key:` lines only. */
export const topLevelKeys = (text: string): readonly string[] => {
  const keys: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):/u.exec(line);
    if (match !== null && !keys.includes(match[1] as string)) keys.push(match[1] as string);
  }
  return keys;
};

/** What a reading says: the line, and whether the file it describes is in effect as written. */
export interface Summary {
  readonly line: string;
  /** `ok`: in effect as written. `attention`: broken, waiting or withheld, so the line is a warning, not a summary. */
  readonly tone: 'ok' | 'attention';
}

const WITHHELD_MARK = 'the text of this file is not shown';

/** The daemon's first problem with a file: an error before a warning, in its own words (a withheld text is not one). */
const firstProblem = (view: z.output<typeof ConfigFileViewSchema>): string | undefined => {
  const problems = view.issues.filter(issue => !issue.message.includes(WITHHELD_MARK));
  return (problems.find(issue => issue.severity === 'error') ?? problems[0])?.message;
};

/**
 * What a domain's config file comes to, in one line. A broken file is said broken (with the daemon's first problem; the
 * last good version stays in effect), a held one is said to wait for the owner's yes, a withheld text is said withheld,
 * and none of them is summarised as if it were in effect. A broken or held file whose text is withheld says both. "No file yet" is only a file that does not exist.
 */
const fileSummary = (input: ConfigFileView, noun: (keys: readonly string[]) => string): Summary => {
  const view = ConfigFileViewSchema.parse(input);
  const withheld = view.issues.find(issue => issue.message.includes(WITHHELD_MARK));
  const unseen =
    withheld === undefined
      ? ''
      : `This device cannot see what is in it: ${withheld.message.replace(/^the text of this file is not shown because /u, 'it is not shown because ')}.`;
  const also = unseen === '' ? '' : ` ${unseen}`;
  if (view.state === 'invalid') {
    const problem = firstProblem(view);
    return {
      tone: 'attention',
      line: `The file has a problem${problem === undefined ? '' : `: ${problem}`}. The last good version stays in effect.${also}`,
    };
  }
  if (view.state === 'pending')
    return {
      tone: 'attention',
      line: `A change to this file is waiting for your yes. The version before it stays in effect.${also}`,
    };
  if (unseen !== '') return { tone: 'attention', line: unseen };
  if (!view.exists) return { tone: 'ok', line: 'No file yet. The defaults apply.' };
  const keys = topLevelKeys(view.text);
  return { tone: 'ok', line: keys.length === 0 ? 'Sets nothing yet. The defaults apply.' : noun(keys) };
};

/** Loops' file: which rules it sets. */
export const loopsSummary = (view: ConfigFileView): Summary => fileSummary(view, keys => `Sets ${keys.join(', ')}.`);

/** The installs of one project in Tools' own answer (only the words this screen draws; a slot's pointer is never read). */
export const ToolsViewSchema = z.object({
  installs: z.array(z.object({ tool: z.string(), install: z.string(), label: z.string().optional() })),
});
export type ToolsView = z.infer<typeof ToolsViewSchema>;

const MOST_TOOLS_SAID = 4;

/** "Installed: aws · work, gh · personal." or that nothing is installed for the project. */
export const toolsSummary = (view: ToolsView): Summary => {
  if (view.installs.length === 0) return { tone: 'ok', line: 'Nothing installed for this project yet.' };
  const names = view.installs.map(each => each.label ?? `${each.tool} · ${each.install}`);
  const shown = names.slice(0, MOST_TOOLS_SAID).join(', ');
  const rest = names.length - MOST_TOOLS_SAID;
  return { tone: 'ok', line: `Installed: ${shown}${rest > 0 ? ` and ${String(rest)} more` : ''}.` };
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
export const pullsSummary = (row: WatchRow | undefined): Summary => {
  if (row === undefined) return { tone: 'ok', line: 'Not watched: no GitHub account is linked yet.' };
  const who = row.watchedBy === 'you' ? 'You chose this' : 'Default';
  if (!row.watch) return { tone: 'ok', line: `Not watched. ${who}.` };
  const alerts = alertWords(row);
  return {
    tone: 'ok',
    line: alerts.length === 0 ? `Watching, no alerts. ${who}.` : `Watching. Alerts: ${alerts.join(', ')}. ${who}.`,
  };
};

/** The PRs & CI screen, where the watch and alert switches live (Pulls' address, the one Projects needs from it). */
export const pullsScreenPath = (daemon: string): string => `/d/${encodeURIComponent(daemon)}/pulls`;

/** Said under a file that has no screen of its owner's yet: where it can be changed. */
export const FILE_ONLY_LINE =
  'This domain has no screen for it yet. Change it under Settings › Files, or with fy config.';

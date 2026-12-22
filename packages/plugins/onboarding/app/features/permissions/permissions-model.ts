/**
 * "PERMISSIONS" AS DATA (pure: no React, no storage, no clock, no network).
 *
 * One page asks how every harness the person picked handles a command it is about to run: Ferretry's autonomous defaults
 * for all of them (one tick), or, under "Change", Auto mode (asks first) / Skip permissions (never asks) per harness. Each
 * harness keeps its answer in ONE key, `permissionMode`, of its own config file (`config/harness-<harness>.yaml`, whose
 * owners are the Claude Code and Codex plugins' contracts); this page only reads and sets that one key, through the kernel's
 * config route and the shared one-key editor, so every other key and comment stays as it was. A harness this page does not
 * know has no file here and is simply not listed.
 */
import type { ChoiceListOption } from '@ferretry/app';
import { editConfigText, readConfigText } from '@ferretry/std/yaml';

export type Mode = 'auto' | 'skip';

/** The harnesses whose permission mode this page sets: their config file, their words and the real flag Skip means. */
export interface PermissionHarness {
  readonly key: string;
  readonly label: string;
  /** The file the config route names (under `config/`). */
  readonly file: string;
  /** The harness's own flag for "never ask": named beside the warning, so nobody is told "autonomous" without knowing what it allows. */
  readonly flag: string;
}

const HARNESSES: readonly PermissionHarness[] = [
  {
    key: 'claude-code',
    label: 'Claude Code',
    file: 'harness-claude-code.yaml',
    flag: '--dangerously-skip-permissions',
  },
  { key: 'codex', label: 'Codex', file: 'harness-codex.yaml', flag: '--dangerously-bypass-approvals-and-sandbox' },
];

/** The harnesses of the pick this page covers, in the order the run walks them (a harness it has no file for is left out). */
export const coveredBy = (on: readonly string[]): readonly PermissionHarness[] =>
  HARNESSES.filter(harness => on.includes(harness.key));

/** The mode a harness's file says: the default (`skip`, owner !A525) when it says none, `null` when it cannot be told safely. */
export function modeOf(text: string): Mode | null {
  const read = readConfigText(text);
  if (!read.ok) return null;
  const { value } = read.read;
  if (value === null || value === undefined) return 'skip';
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const said = (value as Record<string, unknown>).permissionMode;
  if (said === undefined || said === null) return 'skip';
  return said === 'auto' || said === 'skip' ? said : null;
}

/** The file's text with ONLY `permissionMode` set. It throws on a text it cannot read, rather than replacing the file. */
export function withMode(text: string, mode: Mode): string {
  const read = readConfigText(text);
  if (!read.ok || modeOf(text) === null) throw new Error('the file cannot be edited here');
  const { value } = read.read;
  const now = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return editConfigText(text, { ...now, permissionMode: mode }, now, undefined);
}

/** What "Keep ferrets within limits" means for each tool, in its own words (only the tools that were picked). */
const LIMITS: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code blocks what looks risky and sometimes asks you.',
  codex: 'Codex changes files in the project folder and can ask you for more.',
};
/** Only Claude Code's own checks can cost tokens, and only on those logins (the sentence says so itself, so it needs no read of the login; checked against Claude Code's auto-mode billing page, 2026-12-22). */
const API_KEY_LINE = "With an API key, a cloud account or an Enterprise plan, Claude's checks can use extra tokens.";

/** The two choices, nothing ticked: the first (Auto) says what each picked tool does, the second (Skip) what it allows. */
export const optionsOf = (harnesses: readonly PermissionHarness[]): readonly ChoiceListOption[] => [
  {
    id: 'auto',
    title: 'Keep ferrets within limits',
    value: [
      ...harnesses.flatMap(harness => LIMITS[harness.key] ?? []),
      ...(harnesses.some(harness => harness.key === 'claude-code') ? [API_KEY_LINE] : []),
    ].join(' '),
  },
  {
    id: 'skip',
    title: 'Let ferrets act without asking',
    value: 'They run every command without asking, even deleting files. Only on a machine you would let them wipe.',
  },
];

/** What one tool's file comes to: its mode in effect and whether that can be trusted (`invalid` is never read as in effect). */
type ToolState = 'ok' | 'pending' | 'invalid' | 'unknown';
export interface Standing {
  readonly state: ToolState;
  /** The mode in effect; only for `ok`. */
  readonly mode: Mode | null;
}

/** What a file read tells (the page's `ReadFile`, kept to what the model needs). */
export interface FileFacts {
  readonly text: string;
  /** The daemon did not show the text (it looks like a credential). */
  readonly withheld: boolean;
  /** A change to the file waits for the owner. */
  readonly pending: boolean;
  /** The file does not check: it is not in effect at all (the rule of Settings' `alreadySaid`). */
  readonly invalid: boolean;
}

/** A tool whose file could not be read at all (the daemon failed or was silent). */
export const UNREAD: Standing = { state: 'unknown', mode: null };

/** The standing of a file: in effect only when the file is the version in effect and its text is a mode this page can read. */
export function standingOf(file: FileFacts): Standing {
  if (file.invalid) return { state: 'invalid', mode: null };
  if (file.withheld) return { state: 'unknown', mode: null };
  if (file.pending) return { state: 'pending', mode: null };
  const mode = modeOf(file.text);
  return mode === null ? { state: 'unknown', mode: null } : { state: 'ok', mode };
}

/** What Next does for one tool with this pick: nothing (already in effect), nothing (this very pick already waits), write, or it cannot be written. */
export type Plan = 'done' | 'held' | 'write' | 'blocked';
export const planFor = (standing: Standing, heldWith: Mode | undefined, pick: Mode): Plan =>
  standing.state === 'ok'
    ? standing.mode === pick
      ? 'done'
      : 'write'
    : standing.state === 'pending'
      ? heldWith === pick
        ? 'held'
        : 'write'
      : 'blocked';

/** How one tool ended after an attempt, from the files read AFTER it (never from what was sent). */
export type Outcome = 'applied' | 'held' | 'unchanged' | 'unknown';
export const outcomeOf = (after: Standing, pick: Mode): Outcome =>
  after.state === 'ok'
    ? after.mode === pick
      ? 'applied'
      : 'unchanged'
    : after.state === 'pending'
      ? 'held'
      : 'unknown';

export interface Item {
  readonly label: string;
  readonly before: Standing;
  /** This press's own write was held, the read before was in effect, and the file read afterwards is that held write: only then is `before` still what applies while the change waits. */
  readonly oldStands?: boolean | undefined;
  readonly after: Standing;
  readonly outcome: Outcome;
  /** Why the write was refused (the daemon's sentence), when it was. */
  readonly reason?: string | undefined;
  /** The write call broke off with no answer: the file read afterwards is all that is known. */
  readonly unanswered?: boolean | undefined;
  /** Trying again can help: the daemon failed or was silent, or a write was lost; not a refusal, a held change or a file that does not check. */
  readonly retry: boolean;
}

/** `done`: every tool is in effect with the pick. `retry`: stay and try again. `note`: say it once; the next Next with the same pick goes on, recorded later. */
export type Verdict = 'done' | 'retry' | 'note';
export const verdictOf = (items: readonly Item[]): Verdict =>
  items.every(item => item.outcome === 'applied') ? 'done' : items.some(item => item.retry) ? 'retry' : 'note';

/** ": <reason>" without its closing stop (the sentence adds it), or nothing. */
const reasonOf = (reason: string | undefined): string => {
  const text = (reason ?? '').trim().replace(/[.]$/u, '');
  return text === '' ? '' : `: ${text}`;
};
const names = (labels: readonly string[]): string => labels.join(' and ');

const are = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** The setting a tool stays under while a change waits: named only when it is certain (`oldStands`), else the old setting is not named. */
const oldSetting = (item: Item): string | undefined =>
  item.oldStands === true && item.before.state === 'ok'
    ? item.before.mode === 'auto'
      ? 'within limits'
      : 'acting without asking'
    : undefined;

/** Things that would say the same share one sentence: the key is the sentence with the names left out. */
const grouped = <T>(things: readonly T[], keyOf: (thing: T) => string): readonly (readonly T[])[] => {
  const groups = new Map<string, T[]>();
  for (const thing of things) groups.set(keyOf(thing), [...(groups.get(keyOf(thing)) ?? []), thing]);
  return [...groups.values()];
};

/** The words after an attempt, per tool and only from the read that followed it; tools with the same words share a sentence. `heldWords` is the kernel's shared sentence. */
export function wordsOf(items: readonly Item[], verdict: Verdict, heldWords: string): string {
  const kindOf = (item: Item): string =>
    item.outcome === 'held'
      ? `held:${oldSetting(item) ?? ''}`
      : item.outcome === 'unchanged'
        ? item.unanswered === true
          ? 'silent'
          : `refused:${reasonOf(item.reason)}`
        : item.outcome;
  const parts = grouped(items, kindOf).map(group => {
    const first = group[0] as Item;
    const who = names(group.map(item => item.label));
    const count = group.length;
    if (first.outcome === 'applied') return `${who} ${are(count, 'is', 'are')} set.`;
    if (first.outcome === 'held') {
      const old = oldSetting(first);
      const until =
        old === undefined
          ? `the old ${are(count, 'setting applies', 'settings apply')}`
          : `${count === 1 ? who : 'both'} ${
              old === 'within limits'
                ? `${are(count, 'stays', 'stay')} within limits`
                : `${are(count, 'keeps', 'keep')} acting without asking`
            }`;
      return `The change for ${who} waits for your OK. Until then ${until}.`;
    }
    if (first.outcome === 'unchanged')
      return first.unanswered === true
        ? `No answer for ${who}.`
        : `${who} ${are(count, 'was', 'were')} not changed${reasonOf(first.reason)}.`;
    return `Could not read what applies for ${who}.`;
  });
  if (items.some(item => item.outcome === 'held')) parts.push(heldWords);
  // CHANGED = a setting in effect moved (a held change or a file that did not check moved nothing).
  const changed = items.some(
    item => item.after.state === 'ok' && (item.before.state !== 'ok' || item.before.mode !== item.after.mode),
  );
  const unread = items.some(item => item.outcome === 'unknown');
  if (verdict === 'note') {
    const notApplied = items.filter(item => item.outcome !== 'applied');
    const left = notApplied.map(item => item.label);
    // Every tool left is held: each already said "Until then …", so this sentence only says what Next does.
    parts.push(
      notApplied.every(item => item.outcome === 'held')
        ? 'Next goes on.'
        : changed
          ? `Next goes on; until then ${names(left)} ${left.length === 1 ? 'keeps its old setting' : 'keep their old settings'}.`
          : 'Next goes on; until then nothing changes for your ferrets.',
    );
  }
  const silent = items.some(item => item.unanswered === true);
  if (verdict === 'retry')
    parts.push(!changed && !unread && !silent ? 'Nothing was changed. Try Next again.' : 'Try Next again.');
  return parts.join(' ');
}

/** One tool on the closing page: what its file says now. */
export const standingLine = (label: string, standing: Standing, count = 1): string =>
  standing.state === 'ok'
    ? standing.mode === 'auto'
      ? `${label} ${are(count, 'stays', 'stay')} within limits.`
      : `${label} ${are(count, 'acts', 'act')} without asking.`
    : standing.state === 'pending'
      ? `The change for ${label} waits for your OK.`
      : `Could not read what applies for ${label}.`;

/** What the closing page says about one tool; a change that waits adds what applies meanwhile (the file route gives no mode for it). */
export const rowLine = (label: string, standing: Standing, count = 1): string =>
  standing.state === 'pending'
    ? `The change for ${label} waits for your OK. Until then the old ${are(count, 'setting applies', 'settings apply')}.`
    : standingLine(label, standing, count);

/** The closing row of a step left for later: its words, and whether EVERY tool is in effect (only then it carries a tick). */
export interface StandingRow {
  readonly words: string;
  readonly inEffect: boolean;
}
/** Until the read is there, and when it did not come: never an old answer, never an invented one. */
export const CHECKING: StandingRow = { words: 'Checking what applies…', inEffect: false };
export const UNREADABLE: StandingRow = { words: 'Could not read what applies.', inEffect: false };
export const rowOf = (lines: readonly { readonly label: string; readonly standing: Standing }[]): StandingRow => ({
  words: grouped(lines, line => rowLine('', line.standing))
    .map(group =>
      rowLine(names(group.map(line => line.label)), (group[0] as (typeof lines)[number]).standing, group.length),
    )
    .join(' '),
  inEffect: lines.length > 0 && lines.every(line => line.standing.state === 'ok'),
});

/** A covered tool whose install fact has not arrived yet (the facts are held in memory: the first read after a restart has none). */
export const factsPending = (listed: readonly { readonly key: string; readonly install?: unknown }[]): boolean =>
  coveredBy(listed.map(entry => entry.key)).some(
    tool => listed.find(entry => entry.key === tool.key)?.install === undefined,
  );

/** The shell's bare "The daemon answered 500." (no sentence of the machine's own) in plain words; any other sentence stays as it is. */
export const plainWords = (said: string): string => {
  const bare = /^The daemon answered (\d{3})\.?$/u.exec(said.trim());
  if (bare === null) return said;
  return Number(bare[1]) >= 500 ? 'The machine had a problem on its side.' : `The machine refused it (${bare[1]}).`;
};

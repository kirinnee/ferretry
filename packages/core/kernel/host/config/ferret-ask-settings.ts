/**
 * THE SETTINGS A FERRET ASKS FOR: what one wish makes of the files, as the lines a person reads (docs/config-files.md "A ferret asks for a
 * plugin or a setting"). `./ferret-asks.ts` keeps the ask, shows it and settles it; this file only knows files.
 *
 * - THE DOOR IS A LIST: the files the agents' own tools may name (`agentMayName`), and the ones only asked about (`isAskedAbout`); never a person-only
 *   file, and by the exact path: another spelling of a path names no file. Inside a file {@link mayAskSetting} is asked of every setting that would change, not only of the ones named: a whole section carries
 *   what is in it.
 * - THE WISH IS KEPT AS SETTINGS, NOT AS A TEXT. The text is made from the file as it is, so comments and every other line stay, and a
 *   change of another line by the person does not spoil the ask. What is shown is made from the same step that writes.
 * - WHAT CANNOT BE SHOWN WHOLE CANNOT BE ASKED: a value that stands where a key would, one no card can draw, one that is too long.
 */
import { editConfigText } from '@ferretry/std/yaml';
import { HIDDEN_VALUE_TEXT, rawTextHoldsSecret } from '@ferretry/std/credential-words';
import type { ConfigAskList, ConfigAskTitle } from '../../contract/kernel.ts';
import {
  type ConfigAskInput,
  isAskedAbout,
  mayAskSetting,
  OUTSIDE_SETTING,
  projectOfPath,
  READ_WHOLE,
  settingsFileNote,
  settingsFileTitle,
} from '../../contract/ferret-ask.ts';
import { judgeLoosening } from '../../contract/define.ts';
import { ApiError } from '../../contract/http.ts';
import type { ConfigFilesWriter, ConfigTarget } from '../../contract/ports.ts';
import { agentMayName } from './agent-reach.ts';
import { cannotBeAllowed, showableSetting } from './held-for-agents.ts';
import { safeSentence } from './held-requests.ts';
import { schemaModeline } from './schemas.ts';
import { hiddenParts } from './shown-text.ts';

export type AskedSetting = ConfigAskInput['changes'][number];
/** One setting that changes, as a person reads it. No `from`: it is not set now; no `to`: it is taken away. */
interface SettingLine {
  readonly key: string;
  /** What the program calls it; absent: only its key is known. */
  readonly name?: string;
  readonly from?: string;
  readonly to?: string;
  /** What that comes to, where the written value does not say it alike: nothing is written, it is a share, or a size in letters of its own (`40G`). */
  readonly fromHolds?: string;
  readonly toHolds?: string;
}
type Line = SettingLine & { readonly at: readonly string[] };
type Resolved = ConfigTarget & { readonly path: string };

/** What the asked settings make of ONE file as it stands now. */
export interface PreparedFile {
  readonly target: Resolved;
  readonly path: string;
  readonly title: string;
  /** What a person has to know of this file, whatever changes in it. */
  readonly note?: string;
  readonly isNew: boolean;
  /** The version of the file this was made from: a write names it, so a file that moved is never written. */
  readonly etag: string;
  /** What the file said when this was made: the Undo of a yes puts it back. */
  readonly before: string;
  readonly text: string;
  readonly loosens: readonly string[];
  readonly lines: readonly SettingLine[];
  /** Whether the file's own text changes; `false`: only the list kept outside it does, and the file is not written. */
  readonly writes: boolean;
  /** The list kept outside the file that this ask changes (a project's Git accounts): what it is set to, and what it must still be. */
  readonly outside?: { readonly item: string; readonly refs: readonly string[]; readonly was: readonly string[] };
}

export interface AskedSettingsSources {
  writer(): ConfigFilesWriter | undefined;
  resolve(path: string): Resolved | undefined;
  memoryBytes(): Promise<number | undefined>;
  /** What a person calls a project (`config.ask-title`); `undefined` while nobody provides it. */
  title?(): ConfigAskTitle | undefined;
  /** The Git accounts of a project (`config.ask-list`); `undefined` while nobody provides it. */
  list?(): ConfigAskList | undefined;
}

/** The longest value of one line, and of all lines of one ask: more is not read before a yes. */
const MAX_VALUE = 1500;
const MAX_ALL_LINES = 6000;
/** As many as one kept ask names (`ferret-asks-state.ts`, `each`). */
const MAX_LINES = 40;

const refuse = (status: number, sentence: string, code: string): never => {
  throw new ApiError(status, sentence, code);
};

type Mapping = Readonly<Record<string, unknown>>;
const isMapping = (value: unknown): value is Mapping =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** `value` with one setting put in or taken away. Built from entries, so a key spelled `__proto__` is an ordinary key. */
function withSetting(value: unknown, key: readonly string[], to: unknown): Mapping {
  const [first = '', ...rest] = key;
  const entries = new Map(Object.entries(isMapping(value) ? value : {}));
  const inner = rest.length === 0 ? to : withSetting(entries.get(first), rest, to);
  // A section emptied by taking its last setting away goes with it.
  if (inner === undefined || (to === undefined && isMapping(inner) && Object.keys(inner).length === 0))
    entries.delete(first);
  else entries.set(first, inner);
  return Object.fromEntries(entries);
}

type Leaves = ReadonlyMap<string, { readonly key: readonly string[]; readonly value: unknown }>;
/** Every setting a value holds, by its keys; a list is one setting. */
function leavesOf(value: unknown, key: readonly string[] = [], into = new Map<string, never>() as Leaves): Leaves {
  const all = into as Map<string, { key: readonly string[]; value: unknown }>;
  const inside = isMapping(value) ? Object.entries(value) : [];
  if (key.length > 0 && inside.length === 0) all.set(JSON.stringify(key), { key, value });
  for (const [name, each] of inside) leavesOf(each, [...key, name], all);
  return all;
}

const worded = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));
/** What stands in place of an OLD value that may not be shown: the new one is always shown whole. */
const NOT_SHOWN = 'a value that is not shown here';
/** An old value is not what is asked for, so a long one is shown by its beginning, and says so. */
const beginning = (value: string): string =>
  value.length <= MAX_VALUE
    ? value
    : `${value.slice(0, MAX_VALUE)}… (its beginning, of ${String(value.length)} characters)`;

/** A text that is read whole may be longer: it is judged line by line, and once as a whole for a key that spans lines. */
const MAX_WHOLE = 4000;
const roomOf = (path: string): number => (READ_WHOLE.includes(path) ? MAX_WHOLE : MAX_VALUE);
const showable = (path: string, name: string, value: string, hides: readonly string[]): string | undefined =>
  !READ_WHOLE.includes(path) || value.length <= MAX_VALUE
    ? showableSetting(name, value, hides)
    : value.length <= MAX_WHOLE &&
        !rawTextHoldsSecret(value) &&
        value.split('\n').every(line => showableSetting('', line, hides) !== undefined)
      ? value
      : undefined;

/** The settings that differ between two versions of a file, as lines; refused when one of them may not be asked for or shown. */
function linesOf(path: string, before: unknown, after: unknown): readonly Line[] {
  const was = leavesOf(before);
  const now = leavesOf(after);
  const lines: Line[] = [];
  for (const id of new Set([...was.keys(), ...now.keys()])) {
    const old = was.get(id);
    const next = now.get(id);
    if (old !== undefined && next !== undefined && Bun.deepEquals(old.value, next.value, true)) continue;
    const key = (next ?? old)?.key ?? [];
    const name = key.join(' › ');
    if (!mayAskSetting(path, key, next?.value))
      refuse(403, `${name} in ${path} cannot be asked for: only the owner changes it, in Settings.`, 'not_askable');
    if (showableSetting('', name, []) === undefined)
      refuse(
        400,
        `The name of a setting in ${path} cannot be shown to the owner, so it cannot be asked for.`,
        'not_showable',
      );
    const stood = old === undefined ? undefined : showable(path, name, worded(old.value), hiddenParts(before));
    if (READ_WHOLE.includes(path) && old !== undefined && stood === undefined)
      refuse(
        400,
        `${name} in ${path} cannot be shown whole as it stands, so a change of it cannot be asked for. Tell the owner what you need.`,
        'not_showable',
      );
    const from = old === undefined ? undefined : READ_WHOLE.includes(path) ? stood : beginning(stood ?? NOT_SHOWN);
    const said = next === undefined ? undefined : worded(next.value);
    if (said !== undefined && said.length > roomOf(path))
      refuse(
        400,
        `${name} is too long to be read on the request (${String(said.length)} characters, at most ${String(roomOf(path))}).`,
        'not_showable',
      );
    if (
      said !== undefined &&
      (said.includes(HIDDEN_VALUE_TEXT) || showable(path, name, said, hiddenParts(after)) === undefined)
    )
      refuse(
        400,
        `${name} holds something that looks like a key or cannot be shown, so it cannot be asked for. Name a stored secret instead: \${secret:NAME}.`,
        'not_showable',
      );
    lines.push({
      at: key,
      key: name,
      ...(from === undefined ? {} : { from }),
      ...(said === undefined ? {} : { to: said }),
    });
  }
  return lines;
}

/** The plain name of a setting: its own, or the one of its kind ("budgets.*.daily.hard"). */
function namedSetting(names: Readonly<Record<string, string>>, key: readonly string[]): string | undefined {
  const own = Object.entries(names).find(([pattern]) => {
    const parts = pattern.split('.');
    return parts.length === key.length && parts.every((part, at) => part === '*' || part === key[at]);
  });
  return own?.[1].replace('*', () => key[own[0].split('.').indexOf('*')] ?? '');
}

/** What holds for one setting with the file as `written`, in words; `undefined` when nobody can say. */
function holding(target: Resolved, written: unknown, key: readonly string[], memoryBytes: number | undefined) {
  try {
    const parsed = target.def.schema.safeParse(written);
    if (!parsed.success) return undefined;
    const all =
      target.def.inForce?.(parsed.data, memoryBytes === undefined ? {} : { memoryBytes }) ?? (parsed.data as unknown);
    const value = key.reduce<unknown>(
      (at, part) => (isMapping(at) && Object.hasOwn(at, part) ? at[part] : undefined),
      all,
    );
    if (value === undefined || value === null || isMapping(value)) return undefined;
    return Array.isArray(value) && value.length === 0 ? 'nothing' : showableSetting(key.join(' › '), worded(value), []);
  } catch {
    // The words are help beside the change, never the reason it cannot be asked for.
    return undefined;
  }
}
/**
 * What the change allows more of, as the file's own rule says it, corrected by what this computer comes to: a limit of 40 GB written where nothing was allows
 * LESS on a computer that uses 60. The rule itself, asked twice, says which sentences that makes untrue or true; every other sentence stays.
 */
function loosensHere(
  target: Resolved,
  sentences: readonly string[],
  before: Mapping,
  after: Mapping,
  memoryBytes: number | undefined,
): readonly string[] {
  const was = target.def.schema.safeParse(before);
  const now = target.def.schema.safeParse(after);
  if (memoryBytes === undefined || !was.success || !now.success) return sentences;
  const place = { names: () => [] };
  const written = judgeLoosening(target.def, was.data, now.data, place);
  const here = judgeLoosening(target.def, was.data, now.data, { ...place, memoryBytes });
  return [
    ...sentences.filter(each => here.includes(each) || !written.includes(each)),
    ...here.filter(each => !written.includes(each) && !sentences.includes(each)),
  ];
}
const comesToMore = (written: string | undefined): boolean =>
  written === undefined || /%\s*$|^\s*\d+(?:\.\d+)?\s*[KMGT]i?B?\s*$/iu.test(written);

/** The lines with what the program knows of each setting: its plain name, and what holds where the file does not say. */
function explained(
  target: Resolved,
  lines: readonly Line[],
  before: Mapping,
  after: Mapping,
  memoryBytes: number | undefined,
): readonly SettingLine[] {
  return lines.map(({ at, ...line }) => {
    const name = namedSetting(target.def.names ?? {}, at);
    const fromHolds = comesToMore(line.from) ? holding(target, before, at, memoryBytes) : undefined;
    const toHolds = comesToMore(line.to) ? holding(target, after, at, memoryBytes) : undefined;
    return {
      ...line,
      ...(name === undefined ? {} : { name }),
      ...(fromHolds === undefined || fromHolds === line.from ? {} : { fromHolds }),
      ...(toHolds === undefined || toHolds === line.to ? {} : { toHolds }),
    };
  });
}

/** A path in a refusal: what a ferret wrote, as one short plain line. */
const saidPath = (path: string): string => safeSentence(path).slice(0, 80);

/** The files of one ask, in the order they were first named. */
export const pathsOf = (changes: readonly AskedSetting[]): readonly string[] => [
  ...new Set(changes.map(change => change.path)),
];

/** The most Git accounts one ask names for one project (the registry keeps at most this many). */
const MAX_OUTSIDE = 32;

/**
 * The list kept outside a project's file, as a person reads it: what it holds now, what the ask would make of it, and what a yes writes. `undefined`
 * lines when it would stay as it is. Refuses in one sentence when nobody gives it, the project is not known, or a name is not one.
 */
async function outsideList(
  sources: AskedSettingsSources,
  item: string,
  wished: unknown,
): Promise<{
  readonly line: SettingLine | undefined;
  readonly outside: NonNullable<PreparedFile['outside']>;
  /** What the change allows more of: ferrets of this project using accounts it did not link before. Empty when none is added. */
  readonly more: readonly string[];
}> {
  const list =
    sources.list?.() ??
    refuse(503, 'Git accounts is off, so a Git account cannot be linked. Nothing was asked.', 'unavailable');
  if (
    !Array.isArray(wished) ||
    wished.length > MAX_OUTSIDE ||
    !wished.every(word => typeof word === 'string' && word !== '')
  )
    return refuse(
      400,
      `The Git accounts of a project are a list of at most ${String(MAX_OUTSIDE)} account names. Nothing was asked.`,
      'bad_request',
    );
  const now = (await list.read(item)) ?? refuse(404, 'there is no such project', 'not_askable');
  const next = await list.after(item, wished as readonly string[]);
  if (!next.ok) return refuse(400, `${safeSentence(next.sentence)} Nothing was asked.`, 'bad_request');
  const outside = { item, refs: next.refs, was: now.refs };
  if (now.refs.length === next.refs.length && now.refs.every((ref, at) => ref === next.refs[at]))
    return { line: undefined, outside, more: [] };
  const said = (names: readonly string[]): string => names.map(name => safeSentence(name)).join(', ') || 'none';
  // More accounts for a project is more rights for its ferrets: said on the card, and the ask always waits for a person's yes.
  const added = next.refs.flatMap((ref, at) => (now.refs.includes(ref) ? [] : [safeSentence(next.names[at] ?? '')]));
  return {
    line: { key: OUTSIDE_SETTING, name: 'Git accounts', from: said(now.names), to: said(next.names) },
    outside,
    more:
      added.length === 0
        ? []
        : [
            `ferrets working in this project can then push and sign as ${added.join(', ')}; a project that already uses it keeps it, and this one gets it as well`,
          ],
  };
}

/**
 * What the changes make of every file as it stands now. Throws the sentence the ferret is told when one of them cannot be asked for; a file
 * that says so already has no lines.
 */
export async function prepareSettings(
  sources: AskedSettingsSources,
  changes: readonly AskedSetting[],
): Promise<readonly PreparedFile[]> {
  const writer = sources.writer() ?? refuse(503, 'this daemon has no settings to change', 'unavailable');
  const memoryBytes = await sources.memoryBytes().catch(() => undefined);
  const files: PreparedFile[] = [];
  for (const path of pathsOf(changes)) {
    const target = agentMayName(path) || isAskedAbout(path) ? sources.resolve(path) : undefined;
    if (target === undefined || target.def.personOnly === true)
      return refuse(
        403,
        `${saidPath(path)} cannot be asked for: it is not one of the settings files a ferret may ask about.`,
        'not_askable',
      );
    const file = (await writer.read(target)) ?? refuse(404, `there is no ${path}`, 'not_askable');
    if (file.status.state === 'held')
      refuse(
        409,
        `Another change of ${path} already waits for the owner. Ask when that is decided.`,
        'config_conflict',
      );
    if (file.status.state === 'invalid')
      refuse(
        422,
        `${path} cannot be read as it is, so nothing in it can be asked for; tell the owner.`,
        'config_invalid',
      );
    const before: Mapping = isMapping(file.written) ? file.written : {};
    // A project's file may carry one setting that is not in it: the Git accounts it links, kept by Git accounts (`config.ask-list`).
    const project = projectOfPath(path);
    const here = changes.filter(change => change.path === path);
    const listed =
      project === undefined ? [] : here.filter(change => change.key.length === 1 && change.key[0] === OUTSIDE_SETTING);
    if (listed.length > 1) refuse(400, 'Name the Git accounts of a project once. Nothing was asked.', 'bad_request');
    // A project is shown by its name and handle, never by its number; one nobody knows cannot be asked about.
    const named = project === undefined ? undefined : await sources.title?.()?.read(project);
    if (project !== undefined && sources.title?.() !== undefined && named === undefined)
      refuse(404, 'there is no such project', 'not_askable');
    const kept =
      listed[0] === undefined || project === undefined
        ? undefined
        : await outsideList(sources, project, listed[0].value);
    const after = here
      .filter(change => !listed.includes(change))
      .reduce((value: Mapping, change) => withSetting(value, change.key, change.value), before);
    const lines = linesOf(path, before, after);
    const note = settingsFileNote(path);
    const common = {
      target,
      path,
      title: named === undefined ? settingsFileTitle(path) : safeSentence(named),
      ...(kept === undefined ? {} : { outside: kept.outside }),
      ...(note === undefined ? {} : { note }),
      isNew: !file.exists,
      etag: file.etag,
      before: file.text ?? '',
    };
    if (lines.length === 0) {
      // Only the list outside the file changes, or nothing: the file stays as it is and is not written.
      files.push({
        ...common,
        isNew: false,
        text: file.text ?? '',
        loosens: kept?.more ?? [],
        lines: kept?.line === undefined ? [] : [kept.line],
        writes: false,
      });
      continue;
    }
    const text = editConfigText(file.exists ? file.text : undefined, after, before, schemaModeline(target.def, path));
    // Judged as this ferret's own write would be, and never written: a key, a broken value and what it loosens are all said now.
    const judged = await writer.write(target, text, { look: true, byAgent: true, ifMatch: file.etag });
    if (judged.kind === 'conflict')
      return refuse(409, `${path} is being changed right now. Ask again.`, 'config_conflict');
    if (judged.kind !== 'refused' || judged.reason !== 'would_hold')
      return refuse(
        400,
        `${path} would not be right with this: ${
          judged.kind === 'refused'
            ? judged.issues.map(issue => safeSentence(issue.message)).join('; ')
            : 'it cannot be judged'
        }. Nothing was asked.`,
        'config_invalid',
      );
    if (judged.sentences.some(cannotBeAllowed))
      refuse(
        400,
        `What this puts into ${path} cannot be shown safely, so it cannot be asked for. Tell the owner what you need.`,
        'not_showable',
      );
    files.push({
      ...common,
      text,
      loosens: [
        ...loosensHere(target, judged.sentences, before, after, memoryBytes).map(safeSentence),
        ...(kept?.more ?? []),
      ],
      lines: [
        ...explained(target, lines, before, after, memoryBytes),
        ...(kept?.line === undefined ? [] : [kept.line]),
      ],
      writes: true,
    });
  }
  const all = files.flatMap(file => file.lines);
  if (
    all.length > MAX_LINES ||
    all.reduce((sum, line) => sum + line.key.length + (line.to?.length ?? 0), 0) > MAX_ALL_LINES
  )
    refuse(400, 'This is more than a person reads before a yes. Ask for less at once.', 'too_long');
  return files;
}

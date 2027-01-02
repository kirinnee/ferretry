import type { Instant } from '@ferretry/std';
import type { StartSizeFile } from '../../../contract/start-size.ts';

/** An update that adds more than this to every start is worth a word. */
const LARGER_BY_TOKENS = 3_000;
/** So many comparable starts of each version, so that one odd start (a long first message, a large project) proves nothing. */
const STARTS_TO_COMPARE = 3;
const KEPT_GROUPS = 64;
const KEPT_COUNTED = 200;

/** One start that was read: who, when, which starts it compares with, and Claude Code's own part of its first request. */
export interface MeasuredStart {
  readonly ferret: string;
  readonly group: string;
  readonly tokens: number;
}

export interface LargerStart {
  readonly version: string;
  readonly before: string;
  /** How many tokens more, in the group with the most starts. */
  readonly tokens: number;
}

type Version = NonNullable<StartSizeFile['before']>;

const isCounted = (version: Version): boolean => version.groups.some(group => group.starts >= STARTS_TO_COMPARE);

/**
 * The file as it stands for what is installed now. A new version of Claude Code makes the old one the version to compare with (a version
 * with too few starts is passed over, and the one before it stays); a new build of Ferretry forgets both, because then nobody can say
 * whose change it was.
 */
export function startSizeFor(
  file: StartSizeFile | undefined,
  installed: { readonly version: string; readonly build: number; readonly at: Instant },
): StartSizeFile {
  if (file !== undefined && file.build === installed.build && file.now.version === installed.version) return file;
  const last = file === undefined || file.build !== installed.build ? undefined : file;
  const before =
    last === undefined
      ? undefined
      : isCounted(last.now)
        ? { version: last.now.version, groups: last.now.groups }
        : last.before?.version === installed.version
          ? undefined
          : last.before;
  return {
    build: installed.build,
    now: { version: installed.version, since: installed.at, groups: [] },
    ...(before === undefined ? {} : { before }),
    counted: [],
    told: false,
  };
}

/**
 * Whether this ferret can be counted for the installed version: it was MADE after the version was seen, and was not counted yet. Not when it was
 * launched: one that is started again still begins with the request it made under the version before.
 */
export const isDue = (file: StartSizeFile, ferret: { readonly id: string; readonly createdAt: Instant }): boolean =>
  Date.parse(ferret.createdAt) > Date.parse(file.now.since) && !file.counted.includes(ferret.id);

export function withStart(file: StartSizeFile, start: MeasuredStart): StartSizeFile {
  const known = file.now.groups.find(group => group.key === start.group);
  const group = {
    key: start.group,
    starts: (known?.starts ?? 0) + 1,
    least: Math.min(known?.least ?? start.tokens, start.tokens),
  };
  // The group a start belongs to last is the newest, so a full list loses the one nobody has used for longest.
  const groups = [...file.now.groups.filter(one => one !== known), group].slice(-KEPT_GROUPS);
  return {
    ...file,
    now: { ...file.now, groups },
    counted: [...file.counted, start.ferret].slice(-KEPT_COUNTED),
  };
}

/** What the update added to every start, when it is more than {@link LARGER_BY_TOKENS} and the person was not told yet. */
export function largerStart(file: StartSizeFile): LargerStart | undefined {
  const { before, now } = file;
  if (before === undefined || file.told) return undefined;
  const compared = now.groups.flatMap(group => {
    const old = before.groups.find(one => one.key === group.key);
    return old === undefined || Math.min(old.starts, group.starts) < STARTS_TO_COMPARE
      ? []
      : [{ starts: group.starts, tokens: group.least - old.least }];
  });
  const [most] = compared.sort((a, b) => b.starts - a.starts);
  return most === undefined || most.tokens <= LARGER_BY_TOKENS
    ? undefined
    : { version: now.version, before: before.version, tokens: most.tokens };
}

/** The notice's words. Rounded to half a thousand: parts of the number are an estimate. */
export function largerStartWords(larger: LargerStart): {
  readonly title: string;
  readonly why: string;
  readonly context: string;
} {
  const about = (Math.round(larger.tokens / 500) * 500).toLocaleString('en-US');
  return {
    title: 'Each Claude Code start is larger now',
    why: `About ${about} tokens more with every start since version ${larger.version}.`,
    context: [
      `The version before was ${larger.before}. Nothing is broken and you need do nothing.`,
      'Claude Code sends its own tools and skills with each start, and this version sends more. To leave some out, name them under `permissions.deny` or `skillOverrides` in a Claude Code settings file of the profile.',
    ].join(' '),
  };
}

/**
 * DEFAULT-DENY LOOSENING (PLAN §5, rv1 H4). Nobody may change what an ON loop does, or what a project or the machine lets it
 * spend, without the owner: every change to a loop file, a project's loop settings or the machine ceiling is a LOOSENING
 * (held for the owner) EXCEPT the short enumerated list of changes that can only make a loop do less:
 *
 *  - a NUMBER goes down, or a cap that was absent is now present (an added cap can only tighten);
 *  - `stop.until` appears, or moves to an EARLIER instant;
 *  - `enabled` goes from true to false.
 *
 * Everything else is held: `on` and `tz` (two crons cannot be ranked, so each is one leaf), `brief`, `runtime`, `card`,
 * `project`, the report, a bigger number, a cap that was DROPPED, an `until` of another kind. The engine is pure and reads
 * two parsed documents; it says what changed in a person's words ({@link SAYS}) and, for a number, the two numbers, and never quotes any other value
 * (a brief is a person's long text, and a `card`/`runtime` is not worth a sentence of its own).
 *
 * A creation is judged too (`before` is `undefined`): a new loop file is always held, so an agent's new loop waits ONCE
 * for the owner, whose one OK covers create + enable. A new project or machine file is compared with the schema DEFAULTS
 * (the values in effect when there is no file), and so is a deletion of one: removing a file reverts to the defaults, which
 * may be more than the file allowed.
 */

/** What each path is, as a person reads it. A path that is not here is said by its own name. */
const SAYS: Readonly<Record<string, string>> = {
  // One loop's file.
  title: 'its title',
  goal: 'its goal',
  project: 'the project it belongs to',
  card: 'the task it belongs to',
  on: 'when it starts',
  tz: 'its time zone',
  runtime: 'the runtime it uses',
  brief: 'what the ferret is told to do',
  'budget.minutes': 'the limit of one run in minutes',
  'budget.runsPerDay': 'its daily limit of runs',
  'budget.usdPerDay': 'its daily spending limit',
  'budget.usdPerRun': 'the spending limit of one run',
  'budget.concurrent': 'the limit of its runs at once',
  'stop.until': 'when it ends',
  'stop.maxRuns': 'the number of runs after which it stops',
  'stop.haltAfter': 'the number of equal failures in a row after which it stops',
  'report.card': 'what it writes on its task',
  'report.ask': 'when it asks you',
  // A project's settings, and the ceiling of the machine.
  'run.minutes': 'the limit of one run in minutes',
  'run.usd': 'the spending limit of one run',
  'perLoop.usdPerDay': 'the daily spending limit of one loop',
  'perLoop.runsPerDay': 'the daily limit of runs of one loop',
  'perLoop.maxRuns': 'the number of runs for one thing after which a loop stops',
  'perLoop.concurrent': 'the limit of runs of one loop at once',
  haltAfter: 'the number of equal failures in a row after which a loop stops',
  selfHalt: 'the number of stopped loops in an hour after which all of them pause',
  startsPerMinute: 'the limit of ferrets that loops start in a minute',
  queueMax: 'the limit of runs of one loop that wait',
  // The watches.
  brokenAfter: 'the number of failed looks after which a watch says it is broken',
  maxProbes: 'the limit of watches that look at once',
};
/** The numbers over all loops, said with whose they are. */
const saysOfAll = (all: string): Readonly<Record<string, string>> => ({
  concurrentRuns: `the limit of runs at once ${all}`,
  usdPerDay: `the daily spending limit of all loops ${all}`,
  runsPerDay: `the daily limit of runs of all loops ${all}`,
});
/** A number as it is read: money with its sign, never rounded. */
const amount = (path: string, value: unknown): string => `${/usd/iu.test(path) ? '$' : ''}${String(value)}`;

/** Which changed paths count as a tightening. Every other changed path is a loosening. */
export interface LooseningRules {
  /** A number: smaller is tighter; present-where-absent is tighter; dropped is a loosening. */
  readonly lower: readonly string[];
  /** An instant: earlier is tighter; present-where-absent is tighter; dropped is a loosening. */
  readonly earlier?: readonly string[];
  /** A switch: `false` is tighter, from `true`. */
  readonly off?: readonly string[];
  /** Paths compared as ONE value, never opened (`on`: a trigger object has no order). */
  readonly leaves?: readonly string[];
  /** Whose the numbers for ALL loops are: the project's file and the machine's file name them the same way. */
  readonly all?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A stable text of a JSON value, so two spellings of one document compare equal. */
const canonical = (value: unknown): string =>
  isRecord(value)
    ? `{${Object.keys(value)
        .filter(key => value[key] !== undefined)
        .sort()
        .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
        .join(',')}}`
    : Array.isArray(value)
      ? `[${value.map(canonical).join(',')}]`
      : (JSON.stringify(value) ?? 'undefined');

/** Every leaf of a document by dotted path; an empty mapping and an `undefined` are no leaf at all. */
const flatten = (
  value: unknown,
  leaves: ReadonlySet<string>,
  path = '',
  into = new Map<string, unknown>(),
): ReadonlyMap<string, unknown> => {
  if (isRecord(value) && !leaves.has(path)) {
    for (const [key, inner] of Object.entries(value))
      flatten(inner, leaves, path === '' ? key : `${path}.${key}`, into);
  } else if (value !== undefined && !(isRecord(value) && Object.keys(value).length === 0)) {
    into.set(path, value);
  }
  return into;
};

const instantMs = (value: unknown): number | undefined => {
  if (typeof value !== 'string') return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) || !/^\d{4}-\d\d-\d\dT/u.test(value) ? undefined : ms;
};

/**
 * One sentence for every path that changed and is not an enumerated tightening, in path order; none when the edit only
 * tightens. Pure and total: any two JSON values give an answer.
 */
export function loosenings(before: unknown, after: unknown, rules: LooseningRules): readonly string[] {
  const leaves = new Set(rules.leaves ?? []);
  const was = flatten(before, leaves);
  const now = flatten(after, leaves);
  const lower = new Set(rules.lower);
  const earlier = new Set(rules.earlier ?? []);
  const off = new Set(rules.off ?? []);
  const says = new Map(Object.entries({ ...SAYS, ...(rules.all === undefined ? {} : saysOfAll(rules.all)) }));
  const sentences: string[] = [];
  for (const path of [...new Set([...was.keys(), ...now.keys()])].sort()) {
    const a = was.get(path);
    const b = now.get(path);
    if (canonical(a) === canonical(b)) continue;
    const what = says.get(path) ?? path;
    if (lower.has(path)) {
      if (b === undefined) sentences.push(`${what} is no longer set (it was ${amount(path, a)})`);
      else if (a === undefined) continue;
      else if (typeof a === 'number' && typeof b === 'number' && b < a) continue;
      else sentences.push(`${what} goes up from ${amount(path, a)} to ${amount(path, b)}`);
    } else if (earlier.has(path)) {
      const from = instantMs(a);
      const to = instantMs(b);
      if (b === undefined) sentences.push(`${what} is no longer set`);
      else if (a === undefined && to !== undefined) continue;
      else if (from !== undefined && to !== undefined && to < from) continue;
      else sentences.push(`${what} changes to something that is not earlier`);
    } else if (off.has(path) && a === true && b === false) {
    } else if (path === 'enabled' && b === true) {
      sentences.push('it is switched on');
    } else {
      sentences.push(`${what} ${b === undefined ? 'is no longer set' : a === undefined ? 'is set now' : 'changes'}`);
    }
  }
  return sentences;
}

/** The paths of a loop file that may tighten (`config/loops/<slug>.yaml`). */
export const LOOP_FILE_RULES: LooseningRules = {
  lower: [
    'budget.minutes',
    'budget.runsPerDay',
    'budget.usdPerDay',
    'budget.usdPerRun',
    'budget.concurrent',
    'stop.maxRuns',
    'stop.haltAfter',
  ],
  earlier: ['stop.until'],
  off: ['enabled'],
  leaves: ['on'],
};

/** The numbers of a project's loop settings (`config/loop-projects/<project>.yaml`). */
export const PROJECT_SETTINGS_RULES: LooseningRules = {
  all: 'in the project',
  lower: [
    'run.minutes',
    'run.usd',
    'perLoop.usdPerDay',
    'perLoop.runsPerDay',
    'perLoop.maxRuns',
    'perLoop.concurrent',
    'concurrentRuns',
    'haltAfter',
    'selfHalt',
    'usdPerDay',
    'runsPerDay',
  ],
};

/** The numbers of the machine ceiling (`config/loops.yaml`). */
export const MACHINE_CEILING_RULES: LooseningRules = {
  all: 'on this machine',
  lower: ['usdPerDay', 'runsPerDay', 'concurrentRuns', 'startsPerMinute', 'queueMax'],
};

/** A loop file: a creation is always held; a deletion only stops the loop, so it is never a loosening. */
export const loopFileLoosens = (before: unknown, after: unknown): readonly string[] => {
  if (after === undefined) return [];
  if (before === undefined) return ['a new loop waits for the owner (one OK covers creating and switching it on)'];
  return loosenings(before, after, LOOP_FILE_RULES);
};

/** A settings file, judged against the file in effect or, when there is none, the defaults a missing file means. */
export const settingsLoosens =
  (rules: LooseningRules, defaults: unknown) =>
  (before: unknown, after: unknown): readonly string[] =>
    loosenings(before ?? defaults, after ?? defaults, rules);

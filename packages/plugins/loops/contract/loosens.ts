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
 * two parsed documents; it names the path that changed and, for a number, the two numbers, and never quotes any other value
 * (a brief is a person's long text, and a `card`/`runtime` is not worth a sentence of its own).
 *
 * A creation is judged too (`before` is `undefined`): a new loop file is always held, so an agent's new loop waits ONCE
 * for the owner, whose one OK covers create + enable. A new project or machine file is compared with the schema DEFAULTS
 * (the values in effect when there is no file), and so is a deletion of one: removing a file reverts to the defaults, which
 * may be more than the file allowed.
 */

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
  const sentences: string[] = [];
  for (const path of [...new Set([...was.keys(), ...now.keys()])].sort()) {
    const a = was.get(path);
    const b = now.get(path);
    if (canonical(a) === canonical(b)) continue;
    if (lower.has(path)) {
      if (b === undefined) sentences.push(`${path} was dropped`);
      else if (a === undefined) continue;
      else if (typeof a === 'number' && typeof b === 'number' && b < a) continue;
      else sentences.push(`${path} goes up from ${String(a)} to ${String(b)}`);
    } else if (earlier.has(path)) {
      const from = instantMs(a);
      const to = instantMs(b);
      if (b === undefined) sentences.push(`${path} was dropped`);
      else if (a === undefined && to !== undefined) continue;
      else if (from !== undefined && to !== undefined && to < from) continue;
      else sentences.push(`${path} changed to something that is not earlier`);
    } else if (off.has(path) && a === true && b === false) {
      continue;
    } else {
      sentences.push(`${path} ${b === undefined ? 'was dropped' : a === undefined ? 'was added' : 'changed'}`);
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

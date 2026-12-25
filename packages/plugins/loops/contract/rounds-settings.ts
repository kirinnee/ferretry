/**
 * ROUND SETTINGS (owner, 24 Dec 2026: "loop parameters and features should be configurable, and overriden per project").
 * Every number of the rounds is a key here; none is a constant in the round rules. The SAME block, `rounds:`, sits in
 * `config/loops.yaml` (the default of this computer) and in `config/loop-projects/<project>.yaml` (the project's own value).
 * A project's value REPLACES the computer's, up or down; a key the project does not name is the computer's, and a key neither
 * names is the built-in default below, written ONCE (`DEFAULT_ROUNDS`). How long one role may work is the project's `run.minutes`
 * (it stays for repeating loops; a rounds role has its own two clocks below), and the whole-computer ceiling on ferrets alive stays `concurrentRuns`.
 *
 * `ROUND_KEYS` lists every key with the words the page shows, which way raising it moves (a loosening is held for the owner)
 * and which code reads it, so a test can walk the list and fail when a key is read by nobody.
 */
import { z } from 'zod';

const MAX = 1_000;
const count = z.number().int().min(1).max(MAX);

/** What a reviewer only read in the code (no test, input, goal or rule behind it) is worth. */
export const READ_ONLY_CHOICES = ['note', 'try', 'count'] as const;
export const ReadOnlyChoiceSchema = z.enum(READ_ONLY_CHOICES);
export type ReadOnlyChoice = z.infer<typeof ReadOnlyChoiceSchema>;

/** How many reviewers a round has: `auto` is today's rule (one for a small, low-risk change, else two of different makers). */
export const ReviewersSchema = z.union([z.literal('auto'), z.literal(1), z.literal(2)]);
export type Reviewers = z.infer<typeof ReviewersSchema>;

/** The kinds of proof a fault may stand on. Each on or off. */
export const FAULT_KINDS = ['test', 'input', 'goal', 'rule'] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];

/** The `rounds:` block as a person may write it: every key optional, so a project can name only what it changes. */
export const RoundsWrittenSchema = z.strictObject({
  /** Stop and ask after this many rounds. */
  stopAfterRounds: count.optional(),
  /** Stop when the same open problems stay for this many rounds in a row. */
  sameFaultsRounds: count.optional(),
  /** Stop when one problem is open in this many earlier rounds (repeats.ts counts the rounds it was open in). */
  faultReturns: count.optional(),
  /** Stop after this many rounds that did not finish. */
  missedRounds: count.optional(),
  /** The design check comes at this round's verdict (it never fires twice in one run). */
  redesignCheckAt: count.optional(),
  /** How many tasks may have their rounds at once (the board's planner reads this key; `concurrentRuns` counts ferrets, not tasks). */
  tasksAtOnce: count.optional(),
  /** The only clock of a builder or fixer, and of a reviewer: a role that has not come back by then misses its round. */
  builderMinutes: count.optional(),
  reviewerMinutes: count.optional(),
  reviewers: ReviewersSchema.optional(),
  /** Which proof makes a problem count. */
  count: z
    .strictObject({
      test: z.boolean().optional(),
      input: z.boolean().optional(),
      goal: z.boolean().optional(),
      rule: z.boolean().optional(),
    })
    .optional(),
  /** What a reviewer only read in the code is worth. */
  readOnly: ReadOnlyChoiceSchema.optional(),
  /** Repairs of one place: this many times in this many days (the counting is another piece; only the keys live here). */
  repairs: z.strictObject({ times: count.optional(), days: count.optional() }).optional(),
});
export type RoundsWritten = z.infer<typeof RoundsWrittenSchema>;

/** A fully resolved set of numbers: every key has a value. */
export interface RoundSettings {
  readonly stopAfterRounds: number;
  readonly sameFaultsRounds: number;
  readonly faultReturns: number;
  readonly missedRounds: number;
  readonly redesignCheckAt: number;
  readonly tasksAtOnce: number;
  readonly builderMinutes: number;
  readonly reviewerMinutes: number;
  readonly reviewers: Reviewers;
  readonly count: Readonly<Record<FaultKind, boolean>>;
  readonly readOnly: ReadOnlyChoice;
  readonly repairs: { readonly times: number; readonly days: number };
}

/** The built-in defaults, once. */
export const DEFAULT_ROUNDS: RoundSettings = {
  stopAfterRounds: 6,
  sameFaultsRounds: 3,
  faultReturns: 2,
  missedRounds: 2,
  redesignCheckAt: 3,
  tasksAtOnce: 2,
  builderMinutes: 90,
  reviewerMinutes: 45,
  reviewers: 'auto',
  count: { test: true, input: true, goal: true, rule: true },
  readOnly: 'try',
  repairs: { times: 3, days: 14 },
};

/** Where one resolved value comes from. */
export type RoundSource = 'project' | 'machine' | 'default';

/** One key as the page, the loosening check and the walk test see it. `path` is the dotted spelling inside `rounds:`. */
export interface RoundKey {
  readonly path: string;
  readonly words: string;
  /** `up`: a higher number is looser; `down`: a lower one is; `off`: false is; `order`: moving along `order` is. */
  readonly loosens: 'up' | 'down' | 'off' | 'order';
  readonly order?: readonly (string | number)[];
  /** The group of the page. */
  readonly group: 'stops' | 'counts' | 'atOnce' | 'repairs';
  /** The file under packages/plugins/ that reads it (the walk test opens it and looks for the key), or why nothing does yet. */
  readonly reader: string | { readonly unreadWhy: string };
}

export const ROUND_KEYS: readonly RoundKey[] = [
  {
    path: 'stopAfterRounds',
    words: 'Stop and ask after this many rounds',
    loosens: 'up',
    group: 'stops',
    reader: 'loops/contract/round/breaker.ts',
  },
  {
    path: 'sameFaultsRounds',
    words: 'Stop when the same problems stay open this many rounds in a row',
    loosens: 'up',
    group: 'stops',
    reader: 'loops/contract/round/breaker.ts',
  },
  {
    path: 'faultReturns',
    words: 'Stop when one problem is open in this many earlier rounds',
    loosens: 'up',
    group: 'stops',
    reader: 'loops/contract/round/breaker.ts',
  },
  {
    path: 'missedRounds',
    words: 'Stop after this many rounds that did not finish',
    loosens: 'up',
    group: 'stops',
    reader: 'loops/contract/round/breaker.ts',
  },
  {
    path: 'redesignCheckAt',
    words: 'Check the design at this round',
    loosens: 'up',
    group: 'stops',
    reader: 'loops/daemon/lib/rounds/assess.ts',
  },
  {
    path: 'tasksAtOnce',
    words: 'Tasks whose rounds may run at once',
    loosens: 'up',
    group: 'atOnce',
    reader: { unreadWhy: 'the board planner (rounds-plan.ts, PR 4747) reads it once that lands' },
  },
  {
    path: 'builderMinutes',
    words: 'Minutes a builder may work before its round is missed',
    loosens: 'up',
    group: 'stops',
    reader: 'loops/daemon/lib/rounds/adapters.ts',
  },
  {
    path: 'reviewerMinutes',
    words: 'Minutes a reviewer may take before its round is missed',
    loosens: 'up',
    group: 'stops',
    reader: 'loops/daemon/lib/rounds/adapters.ts',
  },
  {
    path: 'reviewers',
    words: 'Reviewers in a round',
    loosens: 'order',
    order: [2, 'auto', 1],
    group: 'atOnce',
    reader: 'loops/daemon/lib/rounds/assess.ts',
  },
  {
    path: 'count.test',
    words: 'A test that fails counts as a problem',
    loosens: 'off',
    group: 'counts',
    reader: 'loops/contract/round/classify.ts',
  },
  {
    path: 'count.input',
    words: 'A wrong result for a named input counts as a problem',
    loosens: 'off',
    group: 'counts',
    reader: 'loops/contract/round/classify.ts',
  },
  {
    path: 'count.goal',
    words: 'A goal of the plan that was missed counts as a problem',
    loosens: 'off',
    group: 'counts',
    reader: 'loops/contract/round/classify.ts',
  },
  {
    path: 'count.rule',
    words: 'A written rule that was broken counts as a problem',
    loosens: 'off',
    group: 'counts',
    reader: 'loops/contract/round/classify.ts',
  },
  {
    path: 'readOnly',
    words: 'What a reviewer only read in the code is worth',
    loosens: 'order',
    order: ['count', 'try', 'note'],
    group: 'counts',
    reader: 'loops/contract/round/classify.ts',
  },
  {
    path: 'repairs.times',
    words: 'Repairs of one place before it is flagged',
    loosens: 'up',
    group: 'repairs',
    reader: { unreadWhy: 'only the keys exist; the counting of repairs is another piece' },
  },
  {
    path: 'repairs.days',
    words: 'Days those repairs are counted over',
    loosens: 'down',
    group: 'repairs',
    reader: { unreadWhy: 'only the keys exist; the counting of repairs is another piece' },
  },
];

const valueAt = (value: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (at, key) => (at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined),
      value,
    );

/** A resolved value of one key, and where it came from: the project's own, else the computer's, else the default. */
export const roundValueOf = (
  path: string,
  machine: RoundsWritten | undefined,
  project: RoundsWritten | undefined,
): { readonly value: unknown; readonly source: RoundSource } => {
  const own = valueAt(project, path);
  if (own !== undefined) return { value: own, source: 'project' };
  const inherited = valueAt(machine, path);
  if (inherited !== undefined) return { value: inherited, source: 'machine' };
  return { value: valueAt(DEFAULT_ROUNDS, path), source: 'default' };
};

/** Every number of the rounds for one project. THE one reader: nothing else spells a default or picks a level. */
export const resolveRounds = (
  machine: RoundsWritten | undefined,
  project: RoundsWritten | undefined,
): RoundSettings => {
  const get = <T>(path: string): T => roundValueOf(path, machine, project).value as T;
  return {
    stopAfterRounds: get('stopAfterRounds'),
    sameFaultsRounds: get('sameFaultsRounds'),
    faultReturns: get('faultReturns'),
    missedRounds: get('missedRounds'),
    redesignCheckAt: get('redesignCheckAt'),
    tasksAtOnce: get('tasksAtOnce'),
    builderMinutes: get('builderMinutes'),
    reviewerMinutes: get('reviewerMinutes'),
    reviewers: get('reviewers'),
    count: { test: get('count.test'), input: get('count.input'), goal: get('count.goal'), rule: get('count.rule') },
    readOnly: get('readOnly'),
    repairs: { times: get('repairs.times'), days: get('repairs.days') },
  };
};

/**
 * The paths of a `rounds:` block that went looser between two documents, in the words of the page. Reading the lists of
 * `ROUND_KEYS` keeps this and the page in one place. A key that is newly absent falls back to the next level, so it is judged
 * by the value it falls back to.
 */
export const roundsLoosenings = (
  before: { readonly machine?: RoundsWritten; readonly project?: RoundsWritten },
  after: { readonly machine?: RoundsWritten; readonly project?: RoundsWritten },
): readonly string[] => {
  const out: string[] = [];
  for (const key of ROUND_KEYS) {
    const was = roundValueOf(key.path, before.machine, before.project).value;
    const now = roundValueOf(key.path, after.machine, after.project).value;
    if (was === now) continue;
    const loose =
      key.loosens === 'up'
        ? Number(now) > Number(was)
        : key.loosens === 'down'
          ? Number(now) < Number(was)
          : key.loosens === 'off'
            ? was === true && now === false
            : (key.order ?? []).indexOf(now as string | number) > (key.order ?? []).indexOf(was as string | number);
    if (loose) out.push(`${key.words} goes from ${String(was)} to ${String(now)}`);
  }
  return out;
};

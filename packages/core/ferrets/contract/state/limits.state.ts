import { defineConfig, defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const LimitsAppliedFile = defineState({
  name: 'limits-applied',
  path: 'limits-applied.json',
  store: 'json',
  format: 1,
});

// ─── limits.yaml (today's `protocol/src/lib/limits.ts`) ───────────────────────────────────────────────────────────

const SIZE_TEXT = /^(\d+(?:\.\d+)?)\s*(%|[KMGT](?:i?B)?|B)?$/iu;
const UNIT_BYTES: Readonly<Record<string, number>> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

export type ParsedLimitSize =
  | { readonly kind: 'bytes'; readonly bytes: number }
  | { readonly kind: 'percent'; readonly percent: number }
  | { readonly kind: 'unlimited' };

/** Today's `parseLimitSize`. */
export function parseLimitSize(value: unknown): ParsedLimitSize | undefined {
  if (typeof value === 'number')
    return Number.isInteger(value) && value > 0 ? { kind: 'bytes', bytes: value } : undefined;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (text.toLowerCase() === 'infinity') return { kind: 'unlimited' };
  const match = SIZE_TEXT.exec(text);
  if (match === null) return undefined;
  const amount = Number(match[1]);
  const unit = (match[2] ?? 'B').toUpperCase();
  if (!(amount > 0)) return undefined;
  if (unit === '%') return amount <= 100 ? { kind: 'percent', percent: amount } : undefined;
  const bytes = Math.floor(amount * (unit === 'B' ? 1 : (UNIT_BYTES[unit.slice(0, 1)] ?? 0)));
  return bytes >= 1 ? { kind: 'bytes', bytes } : undefined;
}

const SizeSchema = z
  .union([z.number().int().positive(), z.string()])
  .refine(value => parseLimitSize(value) !== undefined, {
    message: 'write a size such as 40G or 512M, a percent of the memory budget such as 25%, a byte count, or infinity',
  });
const WeightSchema = z.number().int().min(1).max(10_000);
const TasksSchema = z.union([z.number().int().min(1).max(4_194_304), z.literal('infinity')]);
const CpuPercentSchema = z.number().finite().gt(0).max(100);

export const FleetLimitsSchema = z.strictObject({
  cpuWeight: WeightSchema.optional(),
  memoryHigh: SizeSchema.optional(),
  memoryMax: SizeSchema.optional(),
  swapMax: SizeSchema.optional(),
  tasksMax: TasksSchema.optional(),
  cpuPercent: CpuPercentSchema.optional(),
});
export const FerretLimitsSchema = z.strictObject({
  cpuWeight: WeightSchema.optional(),
  interactiveCpuWeight: WeightSchema.optional(),
  memoryHigh: SizeSchema.optional(),
  memoryMax: SizeSchema.optional(),
  tasksMax: TasksSchema.optional(),
  cpuPercent: CpuPercentSchema.optional(),
});
// ─── what agents may control (today's `machine.agentControl`, `fleet/src/lib/account/schema.ts`) ─────────────

/**
 * "What agents may control" (T, session-spec.html Settings): the things a person can switch off independently for
 * every ferret on this machine — terminals, browsers, the project files, this machine's configuration files
 * (`config.*`) and an agent's own page scripts (`browser.eval`). Never a security boundary against the operator's
 * own agents, only a kill switch for one kind of thing they do. The effective value: every switch stated.
 */
export const AgentControlSchema = z.strictObject({
  terminals: z.boolean(),
  browsers: z.boolean(),
  files: z.boolean(),
  /**
   * Whether an agent may read and edit this machine's configuration files through the `config.*`
   * tools (docs/config-files.md). ON by default, like the three above (the owner's word: a lead may do what a person may). Even on, an agent's
   * edit that loosens spend or authority is held until the owner confirms it — this switch is a kill switch, the confirmation is the guard.
   */
  ferretrySettings: z.boolean(),
  /**
   * Whether an agent may run its own JavaScript in a page it drives (`browser.eval`, in an isolated
   * world: docs/agent-tools.md). ON by default, like Ferretry settings: a script can read what the
   * page holds — on the shared agent profile, sign-ins included. Turning it on again after a person switched it off is a loosening, so it
   * is held until the owner confirms it.
   */
  pageScripts: z.boolean(),
});
export type AgentControl = z.infer<typeof AgentControlSchema>;

/**
 * Today's defaults: every switch on, because the product starts open and the switch is the escape hatch. A switch a person
 * wrote `false` stays off.
 */
export const DEFAULT_AGENT_CONTROL: AgentControl = Object.freeze({
  terminals: true,
  browsers: true,
  files: true,
  ferretrySettings: true,
  pageScripts: true,
});

/** Every switch an answer names: a ferret this daemon does not know may control nothing. */
export const NO_AGENT_CONTROL: AgentControl = Object.freeze({
  terminals: false,
  browsers: false,
  files: false,
  ferretrySettings: false,
  pageScripts: false,
});

/** The switches `limits.yaml` states; an unstated one keeps today's default. */
export const AgentControlOverridesSchema = AgentControlSchema.partial();

export const LimitsFileSchema = z.strictObject({
  enabled: z.boolean().optional(),
  fleet: FleetLimitsSchema.optional(),
  perFerret: FerretLimitsSchema.optional(),
  ionice: z.boolean().optional(),
  /** What every ferret on this machine may control; unstated switches keep {@link DEFAULT_AGENT_CONTROL}. */
  agentControl: AgentControlOverridesSchema.optional(),
});
export type LimitsFile = z.infer<typeof LimitsFileSchema>;

/** The switches in effect: today's defaults with what `limits.yaml` states over them. */
export function effectiveAgentControl(limits: LimitsFile | undefined): AgentControl {
  return { ...DEFAULT_AGENT_CONTROL, ...limits?.agentControl };
}

/**
 * `PATCH /v1/ferrets/agent-control` (docs/config-files.md, rule 3): ONE switch, or a few, of "what agents may control",
 * saved as the person's own change. The route names the switches it was given and nothing else: it never takes a text, a
 * file name or any other key of `limits.yaml`, so a change that waits in the same file (a ferret's `files: true`, say)
 * is neither put into effect nor discarded by it unless it is the SAME switch.
 */
const SWITCHES = AgentControlSchema.shape;

export const AgentControlSaveSchema = z
  .strictObject({
    terminals: SWITCHES.terminals.optional(),
    browsers: SWITCHES.browsers.optional(),
    files: SWITCHES.files.optional(),
    ferretrySettings: SWITCHES.ferretrySettings.optional(),
    pageScripts: SWITCHES.pageScripts.optional(),
    /** The etag of `limits.yaml` on disk the form read (`GET /v1/config/file`): a file that moved since is a `409`. */
    etag: z.string().min(1).max(200).optional(),
  })
  .refine(body => Object.keys(body).some(key => key !== 'etag'), { message: 'name at least one switch' });
export type AgentControlSave = z.infer<typeof AgentControlSaveSchema>;

/**
 * What the save came to. `agentControl` is the version IN EFFECT afterwards (every switch stated), never the text on disk.
 * `problem` says the file has a problem, so a save never reads as "all is well" over a file nothing newer of is in effect.
 * `waiting` is what still waits in `limits.yaml` for the owner (sentences, no values: this save's own change when it
 * loosened and was held, or somebody else's that it left alone); `replaced` is what this save took out of the waiting
 * change because it named the same switch (the person's newer word wins).
 */
export const AgentControlSaveAnswerSchema = z.strictObject({
  outcome: z.enum(['applied', 'pending']),
  etag: z.string(),
  agentControl: AgentControlSchema,
  waiting: z.array(z.string()),
  replaced: z.array(z.string()),
  /** `limits.yaml` does not check after this save: its last good version is in effect and nothing newer is (no text, no value). */
  problem: z.boolean(),
});
export type AgentControlSaveAnswer = z.infer<typeof AgentControlSaveAnswerSchema>;

/** How a loosening names each switch (today's `AGENT_CONTROL_WORDS`). */
const AGENT_CONTROL_WORDS: Readonly<Record<keyof AgentControl, string>> = {
  terminals: 'terminals',
  browsers: 'browsers',
  files: 'project files',
  ferretrySettings: 'Ferretry settings',
  pageScripts: 'page scripts',
};

// ── Loosening (today's `resolveLimits` + `limitsLoosening`, protocol/src/lib/limits.ts:154–:317) ──────────────────

const GIBIBYTE = 1024 ** 3;
const DEFAULT_FLEET_CPU_WEIGHT = 50;
const DEFAULT_FERRET_CPU_WEIGHT = 100;
const DEFAULT_INTERACTIVE_CPU_WEIGHT = 200;
const DEFAULT_FLEET_TASKS_MAX = 16_384;
const DEFAULT_FERRET_TASKS_MAX = 4_096;
/** Memory held back from the fleet: a fixed 4 GiB, never more than half the budget (owner decision !A419). */
const FLEET_RESERVE_BYTES = 4 * GIBIBYTE;

/** A number of bytes or tasks, `null` when there is no cap. */
type Cap = number | null;

const reserveBytes = (ceilingBytes: number): number => Math.floor(Math.min(FLEET_RESERVE_BYTES, ceilingBytes / 2));

function sizeCap(value: number | string | undefined, ceilingBytes: number, fallback: Cap): Cap {
  const parsed = value === undefined ? undefined : parseLimitSize(value);
  if (parsed === undefined) return fallback;
  if (parsed.kind === 'unlimited') return null;
  if (parsed.kind === 'bytes') return parsed.bytes;
  return Math.max(1, Math.floor((parsed.percent / 100) * ceilingBytes));
}

function taskCap(value: number | 'infinity' | undefined, fallback: number): Cap {
  if (value === undefined) return fallback;
  return value === 'infinity' ? null : value;
}

/** What a configuration means on a machine with this budget: every absent setting replaced by its computed default. */
function resolveLimits(config: LimitsFile, memoryCeilingBytes: number) {
  const ceiling = Math.max(1, Math.floor(memoryCeilingBytes));
  const reserve = reserveBytes(ceiling);
  const fleetIn = config.fleet ?? {};
  const ferretIn = config.perFerret ?? {};
  const bound = (high: Cap, max: Cap): Cap => (high !== null && max !== null && high > max ? max : high);
  const fleetMax = sizeCap(fleetIn.memoryMax, ceiling, ceiling - Math.floor(reserve / 2));
  const fleetHigh = bound(sizeCap(fleetIn.memoryHigh, ceiling, ceiling - reserve), fleetMax);
  const ferretMax = sizeCap(ferretIn.memoryMax, ceiling, Math.floor(ceiling * 0.3));
  const ferretHigh = bound(sizeCap(ferretIn.memoryHigh, ceiling, Math.floor(ceiling * 0.25)), ferretMax);
  return {
    enabled: config.enabled ?? true,
    ionice: config.ionice ?? true,
    fleet: {
      cpuWeight: fleetIn.cpuWeight ?? DEFAULT_FLEET_CPU_WEIGHT,
      memoryHigh: fleetHigh,
      memoryMax: fleetMax,
      swapMax: sizeCap(fleetIn.swapMax, ceiling, Math.floor(ceiling * 0.1)),
      tasksMax: taskCap(fleetIn.tasksMax, DEFAULT_FLEET_TASKS_MAX),
      cpuPercent: fleetIn.cpuPercent ?? null,
    },
    perFerret: {
      cpuWeight: ferretIn.cpuWeight ?? DEFAULT_FERRET_CPU_WEIGHT,
      interactiveCpuWeight: ferretIn.interactiveCpuWeight ?? DEFAULT_INTERACTIVE_CPU_WEIGHT,
      memoryHigh: ferretHigh,
      memoryMax: ferretMax,
      tasksMax: taskCap(ferretIn.tasksMax, DEFAULT_FERRET_TASKS_MAX),
      cpuPercent: ferretIn.cpuPercent ?? null,
    },
  };
}

/** `28 GB`, `512 MB`: a size as a person reads it (the units `limits.yaml` takes: 1 GB is 1024 MB). */
const sizeWords = (bytes: Cap): string => {
  if (bytes === null) return 'no limit';
  const gigabytes = Math.round((bytes / GIBIBYTE) * 10) / 10;
  return gigabytes >= 1 ? `${String(gigabytes)} GB` : `${String(Math.max(1, Math.round(bytes / 1024 ** 2)))} MB`;
};

/**
 * What holds with `limits.yaml` as written, for a request that asks to change it. A size is said only when the memory it is counted from was
 * measured, or when it is written as a size; with the limits off nothing is limited, whatever stands there.
 */
export function limitsInForce(file: LimitsFile | undefined, memoryBytes: number | undefined): unknown {
  const written = file ?? {};
  const now = resolveLimits(written, memoryBytes ?? GIBIBYTE);
  const cap = (words: string | number): string | number => (now.enabled ? words : 'no limit while the limits are off');
  const size = (bytes: Cap): string | number | undefined =>
    memoryBytes === undefined && bytes !== null ? undefined : cap(sizeWords(bytes));
  const share = (percent: Cap): string | number => cap(percent === null ? 'no limit' : `${String(percent)}%`);
  const caps = <Group extends typeof now.fleet | typeof now.perFerret>(group: Group) => ({
    ...group,
    memoryHigh: size(group.memoryHigh),
    memoryMax: size(group.memoryMax),
    ...('swapMax' in group ? { swapMax: size(group.swapMax) } : {}),
    tasksMax: cap(group.tasksMax ?? 'no limit'),
    cpuPercent: share(group.cpuPercent),
  });
  return {
    ...now,
    fleet: caps(now.fleet),
    perFerret: caps(now.perFerret),
    agentControl: effectiveAgentControl(file),
  };
}

/** The settings of `limits.yaml` as a person knows them. */
const LIMITS_NAMES = {
  enabled: 'Ferret limits',
  ionice: 'Ferrets let other programs use the disk first',
  'fleet.memoryMax': 'Memory for all ferrets together',
  'fleet.memoryHigh': 'Memory from which all ferrets together are slowed down',
  'fleet.swapMax': 'Swap for all ferrets together',
  'fleet.tasksMax': 'Processes of all ferrets together',
  'fleet.cpuWeight': 'Processor share of all ferrets together, against other programs',
  'fleet.cpuPercent': 'Most processor time for all ferrets together',
  'perFerret.memoryMax': 'Memory for each ferret',
  'perFerret.memoryHigh': 'Memory from which a ferret is slowed down',
  'perFerret.tasksMax': 'Processes of each ferret',
  'perFerret.cpuWeight': 'Processor share of each ferret, against other ferrets',
  'perFerret.interactiveCpuWeight': 'Processor share of a ferret you started, against other ferrets',
  'perFerret.cpuPercent': 'Most processor time for each ferret',
} as const;

/** Words for each cap, so a held change reads as a sentence the owner can confirm. */
const FLEET_WORDS = {
  cpuWeight: 'the CPU weight of all ferrets together',
  memoryHigh: 'the soft memory limit for all ferrets together',
  memoryMax: 'the hard memory limit for all ferrets together',
  swapMax: 'the swap all ferrets together may use',
  tasksMax: 'the processes all ferrets together may run',
  cpuPercent: 'the CPU share all ferrets together may use',
} as const;

const FERRET_WORDS = {
  cpuWeight: 'the CPU weight of each ferret',
  interactiveCpuWeight: 'the CPU weight of a ferret you started',
  memoryHigh: 'the soft memory limit of each ferret',
  memoryMax: 'the hard memory limit of each ferret',
  tasksMax: 'the processes each ferret may run',
  cpuPercent: 'the CPU share each ferret may use',
} as const;

/** A cap's comparable form when the budget is known: bytes or a count, `Infinity` for none. */
const comparable = (cap: Cap | undefined): number => (cap === null ? Number.POSITIVE_INFINITY : (cap ?? 0));

/**
 * One setting compared WITHOUT knowing the budget. Only edits that are provably not looser pass: the same unit
 * written lower, a percent under the default's own percent written where nothing was, no change. A change of unit,
 * or going back to the computed default, cannot be proved tighter, so it is held.
 */
function symbolicRaised(before: unknown, after: unknown, defaultPercent: number | undefined): boolean {
  if (before === after || JSON.stringify(before) === JSON.stringify(after)) return false;
  if (after === undefined) return true;
  if (before === undefined) {
    // Nothing was written, so the baseline is the computed default, which needs the budget. Only a percent that
    // sits under the default's own percent is provably tighter; `infinity`, bytes, and any percent above it cannot
    // be shown to be below the default, so they are held.
    const added = parseLimitSize(after);
    return !(added?.kind === 'percent' && defaultPercent !== undefined && added.percent <= defaultPercent);
  }
  const was = parseLimitSize(before);
  const now = parseLimitSize(after);
  if (was === undefined || now === undefined)
    return typeof after === 'number' && typeof before === 'number' && after > before;
  if (now.kind === 'unlimited') return was.kind !== 'unlimited';
  if (was.kind === 'unlimited') return false;
  if (was.kind !== now.kind) return true;
  return was.kind === 'bytes'
    ? now.kind === 'bytes' && now.bytes > was.bytes
    : now.kind === 'percent' && now.percent > was.percent;
}

const SIZE_FIELDS = new Set(['memoryHigh', 'memoryMax', 'swapMax']);

/** The computed defaults that are a fixed percent of the budget, by `group.field`; the others need the budget. */
const DEFAULT_PERCENTS: Readonly<Record<string, number>> = {
  'fleet.swapMax': 10,
  'perFerret.memoryHigh': 25,
  'perFerret.memoryMax': 30,
};

/** Today's `limitsLoosening`, verbatim: with the budget known it compares what each file RESOLVES to. */
function limitsLoosening(before: LimitsFile, after: LimitsFile, ceilingBytes?: number): readonly string[] {
  const sentences: string[] = [];
  const was = resolveLimits(before, ceilingBytes ?? GIBIBYTE);
  const now = resolveLimits(after, ceilingBytes ?? GIBIBYTE);
  if (was.enabled && !now.enabled)
    sentences.push('ferret limits are switched off, so ferrets may take all of the machine');
  if (was.ionice && !now.ionice) sentences.push('ferrets no longer run at a lower disk priority');
  const check = (
    group: 'fleet' | 'perFerret',
    field: string,
    words: string,
    resolvedBefore: Cap | number | undefined,
    resolvedAfter: Cap | number | undefined,
  ): void => {
    const writtenBefore = (before[group] as Record<string, unknown> | undefined)?.[field];
    const writtenAfter = (after[group] as Record<string, unknown> | undefined)?.[field];
    const raised =
      ceilingBytes !== undefined || !SIZE_FIELDS.has(field)
        ? comparable(resolvedAfter as Cap) > comparable(resolvedBefore as Cap)
        : symbolicRaised(writtenBefore, writtenAfter, DEFAULT_PERCENTS[`${group}.${field}`]);
    if (raised) sentences.push(`${words} was raised`);
  };
  for (const field of Object.keys(FLEET_WORDS) as (keyof typeof FLEET_WORDS)[])
    check('fleet', field, FLEET_WORDS[field], was.fleet[field], now.fleet[field]);
  for (const field of Object.keys(FERRET_WORDS) as (keyof typeof FERRET_WORDS)[])
    check('perFerret', field, FERRET_WORDS[field], was.perFerret[field], now.perFerret[field]);
  return sentences;
}

/**
 * Which `limits.yaml` edits loosen (docs/ferret-limits.md: raising a cap is held for the owner): raising any cap or
 * weight, taking a cap away, switching limits off and turning disk priority off. A config check carries no host
 * budget, so this is today's conservative comparison: absent settings resolve to their computed defaults, and a
 * size edit passes only when it is provably not looser (a change of unit, or a written cap replacing a default
 * that is not a fixed percent, is held). A caller that measured the budget gives it, and what each file comes to is compared.
 */
export function limitsLoosen(
  before: LimitsFile | undefined,
  after: LimitsFile,
  here: { readonly memoryBytes?: number } = {},
): readonly string[] {
  const loosened = [...limitsLoosening(before ?? {}, after, here.memoryBytes)];
  const was = effectiveAgentControl(before);
  const now = effectiveAgentControl(after);
  for (const kind of Object.keys(AGENT_CONTROL_WORDS) as (keyof AgentControl)[])
    if (!was[kind] && now[kind]) loosened.push(`agents may now control ${AGENT_CONTROL_WORDS[kind]}`);
  return loosened;
}

export const LimitsConfigFile = defineConfig({
  file: 'limits.yaml',
  names: LIMITS_NAMES,
  inForce: (written, facts) => limitsInForce(written, facts.memoryBytes),
  schema: LimitsFileSchema,
  axis: 'configure',
  loosens: limitsLoosen,
});

import { LoopNoteSchema } from './loop-state.ts';
import {
  LadderNudgeSchema,
  LadderRetrySchema,
  LadderRestartCountsSchema,
  InterruptedRowsSchema,
} from './ladder-state.ts';
/**
 * Warden's wire schemas, copied from today's `protocol/src/lib/warden.ts` and `config-files.ts` (warden section) with the
 * words renamed (session -> ferret, task -> card, `FleetAgendaItem` -> `WardenAgendaItem`) and every compatibility path
 * dropped (`LegacyWardenTriage`, `migrateLegacyWardenSettings`, `migrateLegacyTriageStatus`, the `triage` key).
 *
 * The status statistics (`spend`, `savings`, `history`, `actionTotals`, `reviveTotals`, `jevChecks`) are today's
 * strict schemas, in the contract's words (a Jev check names its `ferret`); the daemon builds them and the app reads them.
 */
import { InstantSchema, NonNegativeFiniteSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretIdSchema, FerretStateSchema } from '@ferretry/core-ferrets/contract';
import { DEFAULT_DECISION_ENDPOINT, DecisionApiFileSchema, decisionApiLoosens } from './decision-config.ts';
import { WARDEN_JEV_KEY_REFERENCE } from './jev-key.ts';
import { OnePressReportSchema, WardenAutoMoveLoginsSchema } from './one-press.ts';
import {
  barWords,
  dollars,
  everyMinutes,
  investigationsWords,
  JEV_ACT_WORDS,
  listWords,
  MAY_ACT_ALONE_WORDS,
  minutesWords,
  movesWords,
  percent,
  secondsWords,
} from './held-words.ts';

export { WARDEN_JEV_KEY_REFERENCE };

const Positive = z.number().int().positive();
const NonNegative = z.number().int().nonnegative();
/** No reading is judged fresh for less than this: a smaller `staleAfterMs` would leave the Warden nothing to decide on. */
export const MIN_WARDEN_STALE_AFTER_MS = 10_000;
const StaleAfter = z.number().int().min(MIN_WARDEN_STALE_AFTER_MS);

// ─── settings (`config/warden.yaml`) ─────────────────────────────────────────────────────────────────────────────
export const WARDEN_SWEEP_INTERVALS = [1, 2, 5, 10, 15] as const;
export const WardenSweepIntervalSchema = z.literal(WARDEN_SWEEP_INTERVALS);
export const WardenFailoverPolicySchema = z.enum(['fallback', 'round_robin']);
export const WardenAccountSchema = z.strictObject({ agent: z.string().min(1), model: z.string().optional() });
export const WardenFailoverConfigSchema = z.strictObject({
  policy: WardenFailoverPolicySchema,
  failureThreshold: Positive,
  cooldownMinutes: Positive,
});
export const ProviderOutageConfigSchema = z.strictObject({
  minDistinctFerrets: z.number().int().min(2),
  persistenceSweeps: z.number().int().min(2),
  tailLines: Positive,
});
export const WardenLayersSchema = z.strictObject({ jev: z.boolean(), llm: z.boolean() });
export const WARDEN_GUARD_THRESHOLD_RANGE = { min: 0.3, max: 0.95 } as const;
export const WardenGuardConfigSchema = z.strictObject({
  threshold: z.number().min(WARDEN_GUARD_THRESHOLD_RANGE.min).max(WARDEN_GUARD_THRESHOLD_RANGE.max),
  model: z.string().trim().min(1),
  endpoint: z.url({ protocol: /^https$/ }).optional(),
  usdPerMillionInputTokens: NonNegativeFiniteSchema,
});
const DailyCapSchema = z.number().finite().gt(0).max(100);
export const WardenCapsSchema = z.strictObject({
  jevUsdPerDay: DailyCapSchema,
  investigationUsdPerDay: DailyCapSchema,
  maxInvestigationsPerHour: z.number().int().min(1).max(60),
});
const JevActThreshold = z.number().min(0.3).max(1);
export const WardenJevActsSchema = z.strictObject({
  nudge: JevActThreshold,
  resume: JevActThreshold,
  restart: JevActThreshold,
  stop: JevActThreshold,
});
export const DEFAULT_WARDEN_JEV_ACTS = { nudge: 0.7, resume: 0.7, restart: 0.7, stop: 0.8 } as const;
export const WardenMayActAloneSchema = z.strictObject({
  nudge: z.boolean(),
  resume: z.boolean(),
  restart: z.boolean(),
  failover: z.boolean(),
  stop: z.boolean(),
  closeLeftovers: z.boolean(),
  /** The hourly cleanup of ended, merged worktrees (seven-day trash, then purge). A rule, never a verdict; off by default. */
  cleanUpWorktrees: z.boolean(),
  /** The stuck ladder's last step (S3): stop a ferret that answered neither a nudge nor an interrupt. A rule, never a verdict. */
  kill: z.boolean(),
});
export const WardenEventTriggersSchema = z.strictObject({
  turnEnd: z.boolean(),
  question: z.boolean(),
  paneDied: z.boolean(),
});
export const WardenInvestigationConfigSchema = z.strictObject({ effort: z.enum(['low', 'medium', 'high']) });
export const WardenReviveConfigSchema = z.strictObject({
  enabled: z.boolean(),
  windowMinutes: Positive,
  waveSize: z.number().int().min(1).max(3),
  waveGapSeconds: z.number().int().min(10),
  breakerMinutes: Positive,
});
export const DEFAULT_WARDEN_REVIVE = {
  enabled: true,
  windowMinutes: 15,
  waveSize: 3,
  waveGapSeconds: 10,
  breakerMinutes: 30,
} as const;
/**
 * `login_ended` (the ferret's login expired, was revoked or rejected) is a trigger a config may name, and it is in the
 * default list (lead ruling on the logins lane, Q3: move a ferret when its login ENDED).
 */
export const WARDEN_AUTO_MOVE_TRIGGERS = ['rate_limited', 'budget_exceeded', 'login_ended'] as const;
/**
 * Triggers a file may still NAME (so an existing `warden.yaml` is never refused) that nothing acts on yet: `budget_exceeded`
 * is read by no one, because Usage stops a ferret at its hard spend limit and never asks the Warden to move it. No surface
 * offers it, the defaults leave it out, and `fy config check` says "not active yet" for a file that names it.
 */
export const NOT_ACTIVE_TRIGGERS: readonly (typeof WARDEN_AUTO_MOVE_TRIGGERS)[number][] = ['budget_exceeded'];
export const WardenAutoMoveConfigSchema = z.strictObject({
  enabled: z.boolean(),
  when: z.array(z.enum(WARDEN_AUTO_MOVE_TRIGGERS)),
  targets: z.array(z.string().trim().min(1)),
  forceStopBackground: z.boolean(),
  waitMinutes: z.number().int().min(1).max(60),
  maxMovesPerHour: z.number().int().min(1).max(6),
  minHeadroomPercent: z.number().int().min(0).max(90),
  /** A login whose tightest fresh window is used this much has its idle ferrets moved at turn end; 100 = off (only a usage limit moves one). */
  nearLimitPercent: z.number().int().min(50).max(100),
  /** The same for its WORKING ferrets, moved at a break between two steps; 100 = off (only a usage limit moves a working one). */
  nearLimitWorkingPercent: z.number().int().min(50).max(100),
});
/**
 * ON by default (owner ruling 2026-11-15, !A527; v4 shipped it off): a ferret that runs out of tokens is moved to a login with
 * room BY ITSELF between two logins the owner did not take out (auto-move-allowed.ts, owner decision 29 Dec), and
 * PROPOSED to the owner for any other pair (the owner approves the move), or waits and resumes at the reset. An explicit `autoMove.enabled: false` in `warden.yaml` is kept as written, and
 * `targets` is a hard list: a non-empty one is the only place a ferret may be moved to.
 */
export const DEFAULT_WARDEN_AUTO_MOVE = {
  enabled: true,
  when: ['rate_limited', 'login_ended'],
  targets: [],
  forceStopBackground: true,
  waitMinutes: 5,
  maxMovesPerHour: 3,
  minHeadroomPercent: 20,
  nearLimitPercent: 95,
  nearLimitWorkingPercent: 98,
} as const;

/**
 * How old a login's usage reading may be and still be a number the Warden decides on (30 s). Older, or never read:
 * the reading is UNKNOWN — never "100 % left", never "0 %" — and can only lose room, never gain it. Raising it trusts older
 * numbers, so it is a loosening; lowering it only makes more logins unknown, so it is not. Never under {@link MIN_WARDEN_STALE_AFTER_MS}.
 */
export const DEFAULT_WARDEN_STALE_AFTER_MS = 30_000;

const ConfigShape = {
  enabled: z.boolean(),
  revive: WardenReviveConfigSchema,
  autoMove: WardenAutoMoveConfigSchema,
  layers: WardenLayersSchema,
  guard: WardenGuardConfigSchema,
  caps: WardenCapsSchema,
  mayActAlone: WardenMayActAloneSchema,
  jevActs: WardenJevActsSchema,
  events: WardenEventTriggersSchema,
  investigation: WardenInvestigationConfigSchema,
  accounts: z.array(WardenAccountSchema),
  failover: WardenFailoverConfigSchema,
  providerOutage: ProviderOutageConfigSchema,
  intervalMinutes: WardenSweepIntervalSchema,
  unattendedMinutes: Positive,
  minSpawnGapMinutes: NonNegative,
  susThinkingSeconds: Positive,
  susSubprocessSeconds: Positive,
  maxAssignedWardens: Positive,
  assignedCooldownMinutes: NonNegative,
  blessMinutes: NonNegative,
  staleAfterMs: StaleAfter,
};
/** The effective settings: every key present. */
export const WardenConfigSchema = z.strictObject(ConfigShape);
export type WardenConfig = z.infer<typeof WardenConfigSchema>;

/**
 * What a machine's answer may leave out and the page still opens: the two near-limit numbers, which a machine that predates them does not send.
 * The page offers no field for them for now, so it says nothing about them; the defaults stand in the parsed config (never written back).
 */
const withNearLimitDefault = (answer: unknown): unknown => {
  if (typeof answer !== 'object' || answer === null || !('autoMove' in answer)) return answer;
  const moving = (answer as { autoMove: unknown }).autoMove;
  if (typeof moving !== 'object' || moving === null) return answer;
  const { nearLimitPercent, nearLimitWorkingPercent } = DEFAULT_WARDEN_AUTO_MOVE;
  return { ...answer, autoMove: { nearLimitPercent, nearLimitWorkingPercent, ...moving } };
};
const WardenConfigAnsweredSchema = z.preprocess(withNearLimitDefault, WardenConfigSchema);
/**
 * `jev` in `warden.yaml`: which secret the Jev guard spends. Unset, the kernel answers `not_configured` and the guard
 * `not_set`, as before: nothing is sent and nothing is spent. It is the kernel's to read (`kernel.secrets`), not a
 * setting: it is not part of {@link WardenConfig}, and a settings save never writes it.
 */
export const WardenJevFileSchema = z.strictObject({ key: z.literal(WARDEN_JEV_KEY_REFERENCE).optional() });
/** Whether a `warden.yaml` names the Jev key (`jev.key`): the ONE place the key is named, for the guard and the decision port alike. */
export const wardenNamesJevKey = (file: WardenFile | undefined): boolean => file?.jev?.key === WARDEN_JEV_KEY_REFERENCE;
/** `warden.yaml` as written: every setting optional, the nested sections too; what it leaves out is the default's. */
export const WardenFileSchema = z.strictObject({
  jev: WardenJevFileSchema.optional(),
  decisionApi: DecisionApiFileSchema.optional(),
  enabled: z.boolean().optional(),
  revive: WardenReviveConfigSchema.partial().optional(),
  autoMove: WardenAutoMoveConfigSchema.partial().optional(),
  layers: WardenLayersSchema.partial().optional(),
  guard: WardenGuardConfigSchema.partial().optional(),
  caps: WardenCapsSchema.partial().optional(),
  mayActAlone: WardenMayActAloneSchema.partial().optional(),
  jevActs: WardenJevActsSchema.partial().optional(),
  events: WardenEventTriggersSchema.partial().optional(),
  investigation: WardenInvestigationConfigSchema.partial().optional(),
  accounts: z.array(WardenAccountSchema).optional(),
  failover: WardenFailoverConfigSchema.partial().optional(),
  providerOutage: ProviderOutageConfigSchema.partial().optional(),
  intervalMinutes: WardenSweepIntervalSchema.optional(),
  unattendedMinutes: Positive.optional(),
  minSpawnGapMinutes: NonNegative.optional(),
  susThinkingSeconds: Positive.optional(),
  susSubprocessSeconds: Positive.optional(),
  maxAssignedWardens: Positive.optional(),
  assignedCooldownMinutes: NonNegative.optional(),
  blessMinutes: NonNegative.optional(),
  staleAfterMs: StaleAfter.optional(),
});
export type WardenFile = z.infer<typeof WardenFileSchema>;
/**
 * What a settings save may name: `warden.yaml` without `jev`. The key reference is written into the file by its
 * owner, never through the settings route, so a save can neither add it nor take it away.
 */
export const WardenSettingsPatchSchema = WardenFileSchema.omit({ jev: true, decisionApi: true });
export type WardenSettingsPatch = z.infer<typeof WardenSettingsPatchSchema>;
/**
 * A settings save as the route reads it: the patch, and optionally `nameJevKey`, which asks the SAME write to also
 * name the Jev key (`jev.key`), so a first save that must name it is one write of `warden.yaml`, never two.
 */
export const WardenSettingsSaveSchema = WardenSettingsPatchSchema.extend({
  nameJevKey: z.boolean().optional(),
  /** The logins this one save marks, or stops marking, "allowed for automatic moves" (one save, one passkey: `one-press.ts`). */
  autoMoveLogins: WardenAutoMoveLoginsSchema.optional(),
});

/**
 * ON, AND FREE: the sweep runs every two minutes and its rules flag what they find, but both triage layers are off, so
 * nothing is spent until the owner switches Jev or LLM investigation on, each with its own daily cap. Stop is never
 * something an investigation may do alone by default.
 */
export const DEFAULT_WARDEN_CONFIG: WardenConfig = {
  enabled: true,
  revive: DEFAULT_WARDEN_REVIVE,
  autoMove: { ...DEFAULT_WARDEN_AUTO_MOVE, when: [...DEFAULT_WARDEN_AUTO_MOVE.when], targets: [] },
  layers: { jev: false, llm: false },
  guard: { threshold: 0.7, model: 'jev-latest', usdPerMillionInputTokens: 0.042 },
  caps: { jevUsdPerDay: 0.5, investigationUsdPerDay: 2, maxInvestigationsPerHour: 6 },
  mayActAlone: {
    nudge: true,
    resume: true,
    restart: true,
    failover: true,
    stop: false,
    closeLeftovers: true,
    cleanUpWorktrees: false,
    kill: true,
  },
  jevActs: DEFAULT_WARDEN_JEV_ACTS,
  events: { turnEnd: true, question: true, paneDied: true },
  investigation: { effort: 'low' },
  accounts: [],
  failover: { policy: 'fallback', failureThreshold: 2, cooldownMinutes: 30 },
  providerOutage: { minDistinctFerrets: 2, persistenceSweeps: 2, tailLines: 24 },
  intervalMinutes: 2,
  unattendedMinutes: 30,
  minSpawnGapMinutes: 15,
  susThinkingSeconds: 900,
  susSubprocessSeconds: 600,
  maxAssignedWardens: 1,
  assignedCooldownMinutes: 30,
  blessMinutes: 15,
  staleAfterMs: DEFAULT_WARDEN_STALE_AFTER_MS,
};

/** The effective settings of a file: the default with the file's keys laid over it, one level into each section. */
export function effectiveWardenConfig(file: WardenFile): WardenConfig {
  // `jev` and `decisionApi` name what the kernel spends; they are no settings, so they never reach the settings.
  const { jev: _key, decisionApi: _decisions, ...settings } = file;
  const merged: Record<string, unknown> = { ...DEFAULT_WARDEN_CONFIG, ...settings };
  for (const section of [
    'revive',
    'autoMove',
    'layers',
    'guard',
    'caps',
    'mayActAlone',
    'jevActs',
    'events',
    'investigation',
    'failover',
    'providerOutage',
  ] as const)
    merged[section] = { ...DEFAULT_WARDEN_CONFIG[section], ...(file[section] ?? {}) };
  return WardenConfigSchema.parse(merged);
}

/**
 * A file may still NAME `budget_exceeded` (it is never refused); `fy config check` says plainly that it does nothing yet.
 * Reads the file as written, so a default never triggers it.
 */
export function wardenNotes(written: unknown): readonly string[] {
  const moving = (written as { autoMove?: { when?: unknown } } | null | undefined)?.autoMove;
  const when = moving?.when;
  const parts = [
    ...(Array.isArray(when) && when.some(trigger => NOT_ACTIVE_TRIGGERS.some(inactive => inactive === trigger))
      ? [
          `autoMove.when names "${NOT_ACTIVE_TRIGGERS.join('", "')}", which is not active yet: Ferretry stops a ferret at its login's hard spend limit but does not move it, so this does nothing.`,
        ]
      : []),
  ];
  return parts.length === 0 ? [] : [parts.join(' ')];
}

/** Where the Warden's own Jev checks go: the named address, else TypeSafe's own. */
const jevAddress = (endpoint: string | undefined): string => endpoint ?? DEFAULT_DECISION_ENDPOINT;

/** An address by its host only (an address can hold a key in its path, and the sentence is logged as written). */
const hostOf = (endpoint: string | undefined): string => {
  try {
    return new URL(jevAddress(endpoint)).host;
  } catch {
    return 'an address that is not readable';
  }
};

/**
 * A daily amount for a sentence the approval window shows (it hides what is past 159 characters): as written while it is short,
 * else rounded UP to four places, so the line never says less than the file allows and the end of the sentence stays in view.
 */
function windowDollars(value: number): string {
  const written = dollars(value);
  return written.length <= 9 ? written : `$${String(Math.ceil(value * 10_000) / 10_000)}`;
}

/**
 * Which edits of `warden.yaml` LOOSEN what the warden may do or spend (§7.2): a loosening edit is held for the owner.
 * Each entry is a plain sentence naming what widened. Switching things off, lowering a cap or raising a bar never loosens.
 */
export function wardenLoosens(before: WardenFile | undefined, after: WardenFile): readonly string[] {
  const was = effectiveWardenConfig(before ?? {});
  const now = effectiveWardenConfig(after);
  const out: string[] = [];
  if (!was.enabled && now.enabled) out.push('The Warden is switched on');
  for (const act of Object.keys(now.mayActAlone) as (keyof WardenConfig['mayActAlone'])[])
    if (!was.mayActAlone[act] && now.mayActAlone[act]) out.push(MAY_ACT_ALONE_WORDS[act]);
  if (!was.layers.jev && now.layers.jev)
    out.push(
      `Jev (TypeSafe AI) gets the end of the screen of ferrets that look stuck, and a short note; it may act where the Warden may, and ${
        now.guard.usdPerMillionInputTokens === 0
          ? 'has no daily limit'
          : `may spend up to ${windowDollars(now.caps.jevUsdPerDay)} a day`
      }`,
    );
  if (!was.layers.llm && now.layers.llm)
    out.push(
      `An AI on your own login may investigate ferrets that look stuck; no new one starts after ${dollars(now.caps.investigationUsdPerDay)} in a day`,
    );
  if (now.caps.jevUsdPerDay > was.caps.jevUsdPerDay)
    out.push(`Jev may spend ${dollars(now.caps.jevUsdPerDay)} a day (was ${dollars(was.caps.jevUsdPerDay)})`);
  if (now.caps.investigationUsdPerDay > was.caps.investigationUsdPerDay)
    out.push(
      `No new investigation starts after ${dollars(now.caps.investigationUsdPerDay)} in a day (was ${dollars(was.caps.investigationUsdPerDay)})`,
    );
  if (now.caps.maxInvestigationsPerHour > was.caps.maxInvestigationsPerHour)
    out.push(
      `Up to ${investigationsWords(now.caps.maxInvestigationsPerHour)} may start an hour (was ${String(was.caps.maxInvestigationsPerHour)})`,
    );
  for (const act of Object.keys(now.jevActs) as (keyof WardenConfig['jevActs'])[])
    if (now.jevActs[act] < was.jevActs[act])
      out.push(
        `Jev needs to be ${percent(now.jevActs[act])} sure to ${JEV_ACT_WORDS[act]} (was ${barWords(was.jevActs[act])})`,
      );
  if (now.guard.threshold < was.guard.threshold)
    out.push(
      `Jev’s word that a ferret can be left alone, or is stuck, counts from ${percent(now.guard.threshold)} sure (was ${percent(was.guard.threshold)})`,
    );
  if (jevAddress(now.guard.endpoint) !== jevAddress(was.guard.endpoint))
    out.push(
      hostOf(now.guard.endpoint) === hostOf(was.guard.endpoint)
        ? `Jev checks may go to another path on ${hostOf(now.guard.endpoint)}`
        : `Jev checks may go to ${hostOf(now.guard.endpoint)}, which then gets your Jev key and the end of ferrets’ screens`,
    );
  if (now.guard.model !== was.guard.model)
    out.push(
      `Jev checks may ask the model ${now.guard.model}, which can cost more than Ferretry counts (was ${was.guard.model})`,
    );
  if (!was.autoMove.enabled && now.autoMove.enabled) out.push(AUTO_MOVE_WORDS);
  if (now.autoMove.maxMovesPerHour > was.autoMove.maxMovesPerHour)
    out.push(
      `Up to ${movesWords(now.autoMove.maxMovesPerHour)} an hour for one ferret (was ${String(was.autoMove.maxMovesPerHour)})`,
    );
  if (now.maxAssignedWardens > was.maxAssignedWardens)
    out.push(
      `Up to ${investigationsWords(now.maxAssignedWardens)} may run at once (was ${String(was.maxAssignedWardens)})`,
    );
  if (now.staleAfterMs > was.staleAfterMs)
    out.push(
      `A login’s usage reading counts as current for ${secondsWords(now.staleAfterMs)} (was ${secondsWords(was.staleAfterMs)})`,
    );
  out.push(
    ...spendPaceLoosens(was, now),
    ...autoMoveLoosens(was, now),
    ...decisionApiLoosens(before?.decisionApi, after.decisionApi),
  );
  const added = now.accounts.filter(
    account => !was.accounts.some(known => known.agent === account.agent && known.model === account.model),
  );
  if (added.length > 0)
    out.push(
      `Investigations may also run on the ${added.length === 1 ? 'login' : 'logins'} ${listWords(
        added.map(account => (account.model === undefined ? account.agent : `${account.agent} (${account.model})`)),
      )}`,
    );
  return out;
}

/**
 * A lower Jev price makes the dollar cap count less than is really spent; a shorter sweep or spawn gap makes the
 * warden spend more often. Each is held for the owner, in the words the owner confirmed them in before 5.0.
 */
function spendPaceLoosens(was: WardenConfig, now: WardenConfig): readonly string[] {
  return [
    ...(now.guard.usdPerMillionInputTokens < was.guard.usdPerMillionInputTokens
      ? [
          `The Jev cap counts ${dollars(now.guard.usdPerMillionInputTokens)} per million tokens read (was ${dollars(was.guard.usdPerMillionInputTokens)}), so it ${now.guard.usdPerMillionInputTokens === 0 ? 'never stops' : 'stops'} Jev${now.guard.usdPerMillionInputTokens === 0 ? '' : ' later'}`,
        ]
      : []),
    ...(now.intervalMinutes < was.intervalMinutes
      ? [`The Warden checks ${everyMinutes(now.intervalMinutes)} (was ${everyMinutes(was.intervalMinutes)})`]
      : []),
    ...(now.minSpawnGapMinutes < was.minSpawnGapMinutes
      ? [
          now.minSpawnGapMinutes === 0
            ? `Investigations may start with no wait between them (was ${minutesWords(was.minSpawnGapMinutes)})`
            : `Investigations may start ${minutesWords(now.minSpawnGapMinutes)} apart (was ${minutesWords(was.minSpawnGapMinutes)})`,
        ]
      : []),
  ];
}

/**
 * Between two logins that have "Allow automatic moves" on (every one, until the owner turns it off) the Warden moves a ferret by itself; any other move it asks
 * for first (auto-move-allowed.ts, owner decision 17 Dec).
 */
const AUTO_MOVE_WORDS =
  'The Warden may move a ferret to another login: by itself between logins that have "Allow automatic moves" on, otherwise it asks you';

/** Moving a ferret acts only while the warden is on AND moving is. */
const movesOn = (config: WardenConfig): boolean => config.enabled && config.autoMove.enabled;

/** Whether the file says in words that background jobs in the way of a move may be stopped: then nobody has to be told first. */
export const stopsJobsInWords = (file: WardenFile): boolean => file.autoMove?.forceStopBackground === true;

/**
 * What the owner has to hear, once, of the background jobs in the way of a move, while moving is on. `no`: the file itself holds a "no" to
 * stopping them, written there by a person, or by the app of an older version, which wrote the whole section when one key of it was changed; it
 * is never turned. `unset`: the file says nothing, so they are stopped by default. Nothing where the file says yes in words.
 */
export function jobsUnderMoves(
  file: WardenFile,
): { readonly says: 'no' | 'unset'; readonly minutes: number } | undefined {
  const config = effectiveWardenConfig(file);
  if (!movesOn(config) || stopsJobsInWords(file)) return undefined;
  return {
    says: file.autoMove?.forceStopBackground === false ? 'no' : 'unset',
    minutes: config.autoMove.waitMinutes,
  };
}

const AUTO_MOVE_TRIGGER_WORDS: Readonly<Record<(typeof WARDEN_AUTO_MOVE_TRIGGERS)[number], string>> = {
  rate_limited: 'whose login hit a usage limit',
  budget_exceeded: 'whose login passed its hard spend budget',
  login_ended: 'whose login ended',
};

/**
 * A move destroys a ferret's pane and starts it again elsewhere, so whatever lets the warden move in more cases is
 * held: letting it stop background jobs, a new trigger, a newly named login (it may be another provider's, which
 * "any ready login" never reaches), going from a list to any ready login, and a lower headroom floor.
 */
function autoMoveLoosens(was: WardenConfig, now: WardenConfig): readonly string[] {
  const before = was.autoMove;
  const after = now.autoMove;
  return [
    ...(!(movesOn(was) && before.forceStopBackground) && movesOn(now) && after.forceStopBackground
      ? ["The Warden may stop a ferret's background jobs to move it"]
      : []),
    // A trigger nothing acts on yet widens nothing: a file that still names it is never held for the owner.
    ...after.when
      .filter(trigger => !before.when.includes(trigger) && !NOT_ACTIVE_TRIGGERS.includes(trigger))
      .map(trigger => `The Warden may also move a ferret ${AUTO_MOVE_TRIGGER_WORDS[trigger]}`),
    ...after.targets
      .filter(target => !before.targets.includes(target))
      .map(target => `The Warden may move ferrets onto ${target}`),
    ...(before.targets.length > 0 && after.targets.length === 0
      ? ['The Warden may move ferrets onto any ready login of the same kind']
      : []),
    // A lower number moves ferrets off a login earlier, and more often: more authority, so the owner confirms it. Raising it, or 100, is a tightening.
    ...(after.nearLimitPercent < before.nearLimitPercent
      ? [
          `A ferret is moved off a login once it is ${String(after.nearLimitPercent)}% used (was ${String(before.nearLimitPercent)}%)`,
        ]
      : []),
    ...(after.nearLimitWorkingPercent < before.nearLimitWorkingPercent
      ? [
          `A working ferret is moved off a login once it is ${String(after.nearLimitWorkingPercent)}% used (was ${String(before.nearLimitWorkingPercent)}%)`,
        ]
      : []),
    ...(after.minHeadroomPercent < before.minHeadroomPercent
      ? [
          `A login needs only ${String(after.minHeadroomPercent)}% left to be moved onto (was ${String(before.minHeadroomPercent)}%)`,
        ]
      : []),
  ];
}

// ─── detection ───────────────────────────────────────────────────────────────────────────────────────────────────
export const WardenAnomalyKindSchema = z.enum([
  'dead_monitor',
  'unattended_question',
  'abandoned_wreckage',
  'quota_reset_passed',
  'declared_wait_overdue',
  'peer_wait_unanswerable',
  'sus_thinking',
  'sus_subprocess',
  'agent_frozen',
  'bootstrap_degraded',
  'provider_unavailable',
  'owner_request',
  'orphaned_card',
  'report_overdue',
  'input_stuck',
  'inbox_stuck',
]);
export type WardenAnomalyKind = z.infer<typeof WardenAnomalyKindSchema>;
export const LivenessLedgerSchema = z.strictObject({
  lastTranscriptAt: InstantSchema.optional(),
  lastCounterAdvanceAt: InstantSchema.optional(),
  lastTokenAdvanceAt: InstantSchema.optional(),
  lastSubprocessAt: InstantSchema.optional(),
  lastPaneChangeAt: InstantSchema.optional(),
  lastMeaningfulPaneAt: InstantSchema.optional(),
  lastActiveWorkAt: InstantSchema.optional(),
  lastFooterOnlyAt: InstantSchema.optional(),
  lastRealChildAt: InstantSchema.optional(),
  subprocessSince: InstantSchema.optional(),
  subprocessKey: z.string().min(1).optional(),
});
/** A flag: the warden noticing trouble on one ferret. */
export const WardenFlagSchema = z.strictObject({
  kind: WardenAnomalyKindSchema,
  ferret: FerretIdSchema,
  generation: NonNegative.optional(),
  provider: z.string().optional(),
  affectedFerrets: z.array(z.string()).optional(),
  failureClasses: z.array(z.string()).optional(),
  models: z.array(z.string()).optional(),
  name: z.string().optional(),
  label: z.string().optional(),
  state: FerretStateSchema,
  detail: z.string().min(1),
  since: InstantSchema.optional(),
  idleMinutes: NonNegativeFiniteSchema.optional(),
  assignedWarden: z.boolean().optional(),
  ledger: LivenessLedgerSchema.optional(),
  subject: z.string().min(1).optional(),
  /** The board task an orphaned-task flag is about. */
  task: z.strictObject({ id: z.string().min(1) }).optional(),
});
export type WardenFlag = z.infer<typeof WardenFlagSchema>;

// ─── judging ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const WardenVerdictKindSchema = z.enum(['killed', 'revived', 'nudged', 'cleared', 'needs_human', 'unknown']);
export const WardenRecommendedActionSchema = z.enum(['nudge', 'stop', 'resume', 'restart', 'move', 'leave']);
export const WardenRecommendationSchema = z.strictObject({
  action: WardenRecommendedActionSchema,
  reason: z.string(),
  agent: z.string().min(1).optional(),
});
export const WardenVerdictSchema = z.strictObject({
  at: InstantSchema,
  target: FerretIdSchema.optional(),
  name: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  anomalyKind: WardenAnomalyKindSchema.optional(),
  verdict: WardenVerdictKindSchema,
  explicitNeedsHuman: z.boolean().optional(),
  recommendation: WardenRecommendationSchema.optional(),
  reason: z.string().min(1).optional(),
  reportPath: z.string().min(1),
  spawn: z.looseObject({ agent: z.string().min(1), model: z.string().min(1) }).optional(),
});
export const WardenVerdictsViewSchema = z.array(WardenVerdictSchema);

// ─── remedies ────────────────────────────────────────────────────────────────────────────────────────────────────
export const WardenClearedBySchema = z.enum(['jev', 'warden', 'owner']);
export const WardenActionKindSchema = z.enum([
  'bless',
  'nudge',
  'resume',
  'restart',
  'stop',
  'failover',
  'close_leftover',
  'revive',
  'approve_command',
  'refuse_command',
  'interrupt',
  'dismiss_dialog',
]);
export const WardenActionOutcomeSchema = z.enum(['done', 'held', 'failed']);
export const WardenActionSchema = z.looseObject({
  at: InstantSchema,
  ferret: FerretIdSchema,
  action: WardenActionKindSchema,
  outcome: WardenActionOutcomeSchema,
  by: WardenClearedBySchema,
  anomalyKind: WardenAnomalyKindSchema.optional(),
  detail: z.string().min(1),
});
export const WardenInvestigationSchema = z.strictObject({
  id: z.string().min(1),
  state: z.enum(['queued', 'running', 'done']),
  scope: z.enum(['ferret', 'pack']),
  origin: z.enum(['sweep', 'jev', 'owner']),
  target: FerretIdSchema.optional(),
  anomalyKind: WardenAnomalyKindSchema.optional(),
  warden: FerretIdSchema.optional(),
  queuedAt: InstantSchema.optional(),
  startedAt: InstantSchema.optional(),
  finishedAt: InstantSchema.optional(),
  reportPath: z.string().min(1).optional(),
  verdict: WardenVerdictKindSchema.optional(),
  costUsd: NonNegativeFiniteSchema.optional(),
  agent: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  wardenName: z.string().min(1).optional(),
});
export const WardenBlessingViewSchema = z.strictObject({
  ferret: FerretIdSchema,
  kinds: z.array(WardenAnomalyKindSchema),
  expiresAt: InstantSchema,
  by: WardenClearedBySchema,
  streak: Positive.optional(),
  untilChange: z.literal(true).optional(),
});
export type WardenBlessingView = z.infer<typeof WardenBlessingViewSchema>;

// ─── the routes ──────────────────────────────────────────────────────────────────────────────────────────────────
export const WardenTriageReasonSchema = z.enum(['configured', 'disabled', 'jev_cap', 'investigation_cap', 'no_login']);
export const WardenLayerStatusSchema = z.strictObject({
  configured: z.boolean(),
  active: z.boolean(),
  reason: WardenTriageReasonSchema,
});
export const WardenTriageStatusSchema = z.looseObject({ jev: WardenLayerStatusSchema, llm: WardenLayerStatusSchema });

// ─── the status statistics (today's `protocol/src/lib/warden.ts`) ──────────────────────────────────────────────────
export const WardenSpendDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const WardenCapSchema = z.enum(['jev', 'investigation']);
export const WardenSpendSchema = z.object({
  day: WardenSpendDaySchema,
  jevUsd: NonNegativeFiniteSchema,
  jevCapUsd: NonNegativeFiniteSchema,
  investigationUsd: NonNegativeFiniteSchema,
  investigationCapUsd: NonNegativeFiniteSchema,
  pendingInvestigations: NonNegative,
  capsHit: z.array(WardenCapSchema),
  capsPaced: z.array(WardenCapSchema).optional(),
  pacedUntil: InstantSchema.optional(),
  investigationsLastHour: NonNegative,
  maxInvestigationsPerHour: Positive,
});
export const WardenSavingsSchema = z.object({
  day: WardenSpendDaySchema,
  flags: NonNegative,
  jevDecisions: NonNegative,
  jevSkips: NonNegative,
  jevActions: NonNegative.optional(),
  investigations: NonNegative,
  averageInvestigationUsd: NonNegativeFiniteSchema.optional(),
  savedUsd: NonNegativeFiniteSchema.optional(),
});
export const WardenActorCountsSchema = z.object({
  auto: NonNegative,
  jev: NonNegative,
  llm: NonNegative,
  owner: NonNegative.optional(),
});
/** An action kind as the statistics count it: `escalate` is a notification to the owner. */
export const WardenStatActionSchema = z.enum([...WardenActionKindSchema.options, 'escalate']);
export const WardenActionTallySchema = WardenActorCountsSchema.extend({
  action: WardenStatActionSchema,
  outcome: WardenActionOutcomeSchema,
});
export const WardenReviveResultsSchema = z.object({
  progressed: WardenActorCountsSchema,
  stalled: WardenActorCountsSchema,
});
export const WardenJevCheckVerdictSchema = z.enum(['healthy', 'acted', 'handed_on', 'skipped']);
export const WardenJevCheckWhySchema = z.enum([
  'unsure',
  'not_sure_enough',
  'never_alone',
  'not_allowed',
  'no_message',
  'cannot_choose_login',
  'not_offered',
  'failed',
  'already_acted',
  'act_failed',
  'jev_cap',
  'jev_paced',
]);
export const WardenJevCheckRouteSchema = z.enum(['investigation', 'owner']);
export const WARDEN_JEV_PATH_MAX = 12;
export const WardenJevPathStepSchema = z.object({
  node: z.string().min(1).max(64),
  kind: z.enum(['fact', 'judgement']),
  answer: z.enum(['yes', 'no']),
  confidence: z.number().min(0).max(1).optional(),
});
export const WardenJevPathSchema = z.array(WardenJevPathStepSchema).max(WARDEN_JEV_PATH_MAX);
/** One check Jev made of a flag, naming the ferret it was about. */
export const WardenJevCheckSchema = z.object({
  at: InstantSchema,
  ferret: z.string().min(1),
  anomalyKind: WardenAnomalyKindSchema,
  verdict: WardenJevCheckVerdictSchema,
  act: WardenActionKindSchema.exclude([
    'bless',
    'close_leftover',
    'revive',
    'approve_command',
    'refuse_command',
    'interrupt',
    'dismiss_dialog',
  ]).optional(),
  why: WardenJevCheckWhySchema.optional(),
  route: WardenJevCheckRouteSchema.optional(),
  confidence: z.number().min(0).max(1),
  costUsd: NonNegativeFiniteSchema,
  path: WardenJevPathSchema.optional(),
  node: z.string().min(1).max(64).optional(),
});
export const WardenJevDayStatsSchema = z.object({
  checks: NonNegative,
  healthy: NonNegative,
  acted: NonNegative,
  handedOn: NonNegative,
  skippedForCap: NonNegative,
});
export const WardenDayStatsSchema = z.object({
  day: WardenSpendDaySchema,
  flags: NonNegative,
  jevDecisions: NonNegative,
  investigations: NonNegative,
  jevUsd: NonNegativeFiniteSchema,
  investigationUsd: NonNegativeFiniteSchema,
  moved: WardenActorCountsSchema,
  cleared: WardenActorCountsSchema,
  stopped: WardenActorCountsSchema,
  asked: WardenActorCountsSchema,
  jev: WardenJevDayStatsSchema.optional(),
  acts: z.array(WardenActionTallySchema).optional(),
  reviveResults: WardenReviveResultsSchema.optional(),
});

/** The stuck ladder steps a ferret can be on while it runs, in the order it climbs them (Surfaces S4). */
export const WARDEN_LADDER_STEPS = [
  'checking',
  'nudged',
  'interrupted',
  'login_renewed',
  'login_waiting',
  'login_lapsed',
  'login_ended',
] as const;
export const WardenLadderStepNameSchema = z.enum(WARDEN_LADDER_STEPS);
/**
 * Where one running ferret stands: checking (a model is unsure), nudged or interrupted on the ladder, or on a login that was
 * not renewed (waiting on its sign-in request, lapsed, or ended). Read-only; a ferret on no step has no row.
 */
export const WardenLadderStepSchema = z.strictObject({
  ferret: z.string().min(1),
  step: WardenLadderStepNameSchema,
  /** When the step began (an ISO instant); absent when the daemon cannot say. */
  since: z.string().min(1).optional(),
});
export type WardenLadderStep = z.infer<typeof WardenLadderStepSchema>;

/** The states of Warden watching its own sweep: `quiet` is a running sweep with no progress, `overloaded` is a daemon that is late, not Warden. */
export const WARDEN_SELF_WATCH_STATES = ['ok', 'quiet', 'silent', 'failing', 'overloaded'] as const;
export const WardenSelfWatchStateSchema = z.enum(WARDEN_SELF_WATCH_STATES);
/** Whether Warden's own sweep is healthy, in one plain sentence (no pane text, path or secret). Absent from an older daemon. */
export const WardenSelfWatchSchema = z.strictObject({
  state: WardenSelfWatchStateSchema,
  since: InstantSchema.optional(),
  sentence: z.string().min(1).optional(),
});
export type WardenSelfWatch = z.infer<typeof WardenSelfWatchSchema>;

/**
 * The busy computer is holding the Warden's optional work: the closer looks at stuck ferrets always, and automatic restarts too unless
 * only the processor is busy (`cpuOnly`: then crashed ferrets still restart, one at a time). Since when and why: `load` is the load
 * average, `stall` a pressure stall. Prompts and moves go on either way. Absent: it is not held (or an older daemon). It goes by itself;
 * no item, no push.
 */
export const WardenLoadWaitSchema = z.strictObject({
  /** Absent when the daemon came into a busy computer and cannot know when it began: no hour is said rather than a wrong one. */
  since: InstantSchema.optional(),
  reason: z.enum(['load', 'stall']),
  /** Only the processor is busy (memory and disk are not): the Warden still restarts crashed ferrets, one at a time. Absent otherwise. */
  cpuOnly: z.literal(true).optional(),
});
export type WardenLoadWait = z.infer<typeof WardenLoadWaitSchema>;

/** One of the Warden's own open notices about the machine (disk or memory pressure ...), in the words the Inbox shows. */
export const WardenOpenNoticeSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  why: z.string(),
  howToResolve: z.string(),
  since: InstantSchema,
  /** Waits on the owner (free the disk), as against one that only informs (a day line): only the first counts as a need. */
  needsOwner: z.boolean(),
});
export type WardenOpenNotice = z.infer<typeof WardenOpenNoticeSchema>;

/** One of the Warden's own open notices that sits on one ferret ("Zoe is waiting on a trust prompt"). */
export const WardenFerretNoticeSchema = z.object({
  id: z.string().min(1),
  ferret: FerretIdSchema,
  title: z.string().min(1),
  why: z.string(),
  since: InstantSchema,
});
export type WardenFerretNotice = z.infer<typeof WardenFerretNoticeSchema>;

/** `GET /v1/warden/status`. */
export const WardenStatusViewSchema = z.looseObject({
  /** Owner-only list of the running ferrets that cannot call an MCP server yet (names only). Listing restarts nobody. */
  mcpOutdated: z.array(z.strictObject({ ferret: z.string().min(1), servers: z.array(z.string().min(1)) })).optional(),
  config: WardenConfigAnsweredSchema,
  /** Recorded outage history, never a probe triggered by reading status. Absent means unknown. */
  network: z.strictObject({ offline: z.boolean(), since: InstantSchema.optional() }).optional(),
  lastSweepAt: InstantSchema.optional(),
  nextSweepAt: InstantSchema.optional(),
  flags: z.array(WardenFlagSchema),
  fingerprint: z.string(),
  liveWarden: z.string().optional(),
  /** A ferret's view only: whether some Warden is investigating, when whose it is is not the ferret's to know. */
  wardenRunning: z.boolean().optional(),
  lastSpawnAt: InstantSchema.optional(),
  lastReport: z.strictObject({ reportId: z.string().min(1), head: z.string() }).optional(),
  triage: WardenTriageStatusSchema,
  spend: WardenSpendSchema.optional(),
  savings: WardenSavingsSchema.optional(),
  investigations: z.array(WardenInvestigationSchema),
  actions: z.array(WardenActionSchema),
  blessings: z.array(WardenBlessingViewSchema),
  history: z.array(WardenDayStatsSchema).optional(),
  actionTotals: z.array(WardenActionTallySchema).optional(),
  reviveTotals: WardenReviveResultsSchema.optional(),
  /** The live ladder step of each ferret that is on one. Absent from an older daemon: no step is shown, never a guess. */
  ladder: z.array(WardenLadderStepSchema).optional(),
  jevChecks: z.array(WardenJevCheckSchema).optional(),
  /** Whether Warden's own sweep is running as it should. Absent from an older daemon: nothing is said, as before. */
  selfWatch: WardenSelfWatchSchema.optional(),
  /** Whether a busy computer holds the Warden's optional work right now, and since when. Absent from an older daemon: nothing is said. */
  loadWait: WardenLoadWaitSchema.optional(),
  /**
   * The Warden's own OPEN machine notices (owner view only). Absent means "not read" (a ferret's view, or Asks could not be
   * read), NEVER "none": a surface that says "no notifications" must have an array, empty or not.
   */
  notices: z.array(WardenOpenNoticeSchema).optional(),
  /**
   * The Warden's own OPEN notices about ferrets (owner view only), the newest 20, a flag above or not. Absent means "not read", as
   * for `notices`. Every reader of this answer reads it loosely, so an app from before this field passes it over.
   */
  ferretNotices: z.array(WardenFerretNoticeSchema).optional(),
});
/** `POST /v1/warden/run`: `spawn` also starts a warden for what the sweep found; default off. */
export const WardenRunRequestSchema = z.strictObject({ spawn: z.boolean().default(false) });
export const WardenRunViewSchema = z.strictObject({
  sweptAt: InstantSchema,
  flags: z.array(WardenFlagSchema),
  spawned: z.string().optional(),
  assignedWardens: z.array(z.string()).optional(),
  message: z.string().optional(),
});
export const WardenInvestigateRequestSchema = z.strictObject({
  ferret: FerretIdSchema,
  note: z.string().trim().min(1).max(500).optional(),
});
export const WardenInvestigateViewSchema = z.strictObject({
  ferret: FerretIdSchema,
  state: z.enum(['queued', 'running']),
  position: Positive.optional(),
  warden: FerretIdSchema.optional(),
  message: z.string().min(1),
});
export const WARDEN_LEAVE_DURATIONS = ['1h', '4h', 'until_change'] as const;
export const WardenLeaveDurationSchema = z.enum(WARDEN_LEAVE_DURATIONS);
export const WardenLeaveRequestSchema = z.strictObject({ ferret: FerretIdSchema, duration: WardenLeaveDurationSchema });
export const WardenLeaveViewSchema = z.strictObject({ blessing: WardenBlessingViewSchema, message: z.string().min(1) });

/** `GET /v1/warden/agenda`: who needs you, with the warden's judgement of each. Read-only. */
export const WardenJudgementSchema = z.strictObject({
  state: z.enum(['judged', 'pending', 'queued', 'failed', 'none']),
  verdict: WardenVerdictKindSchema.optional(),
  reason: z.string().min(1),
  judgedBy: z.looseObject({}).optional(),
  at: InstantSchema.optional(),
  reportPath: z.string().min(1).optional(),
  recommendation: WardenRecommendationSchema.optional(),
  stale: z.boolean().optional(),
});
export const WardenAgendaItemSchema = z.strictObject({
  ferret: FerretIdSchema,
  name: z.string().optional(),
  label: z.string().optional(),
  ferretState: FerretStateSchema.optional(),
  id: z.string().min(1),
  source: z.enum(['card', 'question', 'agent-raised', 'warden-flag', 'warden-action']),
  subject: z.string(),
  why: z.string(),
  context: z.string().optional(),
  waitingSince: InstantSchema,
  howToResolve: z.string(),
  recommendation: WardenRecommendationSchema.optional(),
  raisedBy: z.enum(['human', 'agent', 'daemon']).optional(),
  raisedByName: z.string().optional(),
  judgement: WardenJudgementSchema.optional(),
  fromFlag: z.boolean().optional(),
  provider: z.string().optional(),
  anomalyKind: WardenAnomalyKindSchema.optional(),
});
export const WardenAgendaViewSchema = z.strictObject({
  generatedAt: InstantSchema,
  lastSweepAt: InstantSchema.optional(),
  outcome: z.enum(['items', 'clean-sweep', 'degraded', 'no-sweep']),
  wardenDegraded: z.strictObject({ since: InstantSchema.optional(), reason: z.string().min(1) }).optional(),
  items: z.array(WardenAgendaItemSchema),
  verdictCoverage: z.strictObject({ limit: Positive, truncated: z.boolean() }),
});

// ─── stored files ────────────────────────────────────────────────────────────────────────────────────────────────
/** `state/warden/state.json`: sweep memory (fingerprint, last spawn, liveness ledgers). Condensed. */
export const WardenStateFileSchema = z.looseObject({
  format: z.literal(1),
  recoveryEpisodes: InterruptedRowsSchema.optional(),
  recoveryNotes: z.record(z.string(), LadderNudgeSchema).optional(),
  recoveryDelays: z.record(z.string(), LadderRetrySchema).optional(),
  recoveryRestarts: LadderRestartCountsSchema.optional(),
  loopNotes: z.record(z.string(), LoopNoteSchema).optional(),
});
/**
 * `state/warden/episode-key.json` (`0600`): the random secret the command prompts' episodes are keyed with (HMAC-SHA256), so
 * the memory kept of a prompt is never a bare hash of its command. Never logged, never in a route or an Activity line.
 */
export const EpisodeKeyFileSchema = z.strictObject({ format: z.literal(1), key: z.string().regex(/^[0-9a-f]{64}$/u) });
/** `state/warden/remembered.json`: the blessings ("leave it alone"). Damaged reads as none: the warden judges again. */
export const RememberedFileSchema = z.strictObject({
  format: z.literal(1),
  blessings: z.array(WardenBlessingViewSchema),
});
/** `state/warden/jev-checks/<day>.json`: one day of guard-model checks. Condensed. */
export const JevChecksFileSchema = z.looseObject({ format: z.literal(1) });

export type WardenInvestigateRequest = z.infer<typeof WardenInvestigateRequestSchema>;
export type WardenLeaveRequest = z.infer<typeof WardenLeaveRequestSchema>;
export type WardenRunView = z.infer<typeof WardenRunViewSchema>;

/** `GET /v1/warden/config` and the answer to `PATCH`: the effective settings and what an owner should know about them. */
export const WardenLoginViewSchema = z.strictObject({
  source: z.enum(['configured', 'machine_default', 'not_set']),
  unknown: z.array(z.string().min(1)),
  available: z.array(z.string().min(1)),
});
export const WardenConfigViewSchema = z.strictObject({
  config: WardenConfigAnsweredSchema,
  accounts: z.array(WardenAccountSchema),
  warnings: z.array(z.string()),
  login: WardenLoginViewSchema.optional(),
  /** On a settings change only: the sentences of the edit the daemon held for the owner (a loosening waits for them). */
  held: z.array(z.string()).optional(),
  /**
   * Whether `warden.yaml` names the Jev key (`jev.key`) — the one thing the kernel needs before it will spend it. A
   * fact about a reference, never the key. Absent from a daemon that predates it: the card then says what it did.
   */
  jevKey: z.enum(['named', 'not_named']).optional(),
  /**
   * `true` while `warden.yaml` is there, does not check, and no good older copy is in effect: the machine then runs on its own fail-closed
   * numbers (`config` holds them), so a screen must not show them as the owner's. Absent otherwise (a file that reads, or a kept good copy).
   */
  unreadable: z.literal(true).optional(),
  /** On a save that also moved login marks: every file it meant to write and which are in effect (`one-press.ts`). */
  onePress: OnePressReportSchema.optional(),
});
export type WardenConfigView = z.infer<typeof WardenConfigViewSchema>;

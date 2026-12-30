/**
 * Settings › Warden, worked out without a browser: which entries are wrong, the plain-English summary
 * of what the settings will do, and the smallest PATCH that says what changed.
 *
 * The form edits a whole `WardenConfig`. A number field the owner cleared holds `NaN` until it is fixed,
 * so the summary can say "(fix)" instead of quoting a number nobody typed, and Save stays off.
 *
 * Exported for onboarding: the new-machine flow sets the Warden up with this same form.
 */

import { NOT_ACTIVE_TRIGGERS } from '../../../contract/index.ts';
import {
  WARDEN_AUTO_MOVE_HEADROOM_RANGE,
  WARDEN_AUTO_MOVE_MOVES_RANGE,
  WARDEN_AUTO_MOVE_WAIT_RANGE,
  WARDEN_CONFIG_SECTIONS,
  type WardenAutoMoveTrigger,
  type WardenAccount,
  type WardenConfig,
  type WardenConfigPatch,
  type WardenConfigView,
  type WardenEffort,
  type WardenMayActAlone,
} from '../../wire.ts';
import type { PickerAccount } from '../../lib/account-picker.ts';

/** Whether the Jev key is in this machine's secret store. `unknown` when that could not be read. */
/** `not_named`: a key is stored in Speed-ups, but `warden.yaml` does not name it, so the kernel spends nothing. */
type JevKeyState = 'set' | 'missing' | 'not_named' | 'unknown' | 'off';

export interface JevKeyStatus {
  /** `off`: Voice, which answers it, is not running on the daemon — the form shows no key line at all. */
  readonly state: JevKeyState;
  /** Where to get a key, from the daemon's own Speed-ups description. */
  readonly keyUrl?: string;
}

export interface WardenFormErrors {
  readonly jevUsdPerDay?: string;
  readonly investigationUsdPerDay?: string;
  readonly maxInvestigationsPerHour?: string;
  readonly maxAssignedWardens?: string;
  readonly blessMinutes?: string;
  readonly moveWaitMinutes?: string;
  readonly movesPerHour?: string;
  readonly minHeadroomPercent?: string;
}

/** The limits the form offers. The daemon's own schema is wider; these are what a person should pick. */
export const WARDEN_FORM_LIMITS = {
  capUsd: { min: 0.01, max: 100 },
  perHour: { min: 1, max: 60 },
  atATime: { min: 1, max: 4 },
  blessMinutes: { min: 1, max: 240 },
  moveWaitMinutes: WARDEN_AUTO_MOVE_WAIT_RANGE,
  movesPerHour: WARDEN_AUTO_MOVE_MOVES_RANGE,
  minHeadroomPercent: WARDEN_AUTO_MOVE_HEADROOM_RANGE,
} as const;

const CAP_ERROR = 'Enter a cap between $0.01 and $100.';
const inRange = (value: number, min: number, max: number): boolean => value >= min && value <= max;
const wholeInRange = (value: number, range: { readonly min: number; readonly max: number }): boolean =>
  Number.isInteger(value) && inRange(value, range.min, range.max);

/**
 * Only the settings in play are checked: with both layers off nothing spends or investigates, so the
 * hidden caps cannot block a save. Jev's cap is Jev's; the investigation caps are the LLM layer's; the
 * cooldown applies to a clear by either.
 */
export const wardenFormErrors = (config: WardenConfig): WardenFormErrors => {
  const { jev, llm } = config.layers;
  const moving = autoMoveErrors(config);
  if (!jev && !llm) return moving;
  const { capUsd, perHour, atATime, blessMinutes } = WARDEN_FORM_LIMITS;
  const errors: { -readonly [K in keyof WardenFormErrors]: string } = { ...moving };
  if (jev && !inRange(config.caps.jevUsdPerDay, capUsd.min, capUsd.max)) errors.jevUsdPerDay = CAP_ERROR;
  if (llm && !inRange(config.caps.investigationUsdPerDay, capUsd.min, capUsd.max))
    errors.investigationUsdPerDay = CAP_ERROR;
  if (llm && !wholeInRange(config.caps.maxInvestigationsPerHour, perHour)) errors.maxInvestigationsPerHour = '1 to 60.';
  if (llm && !wholeInRange(config.maxAssignedWardens, atATime)) errors.maxAssignedWardens = '1 to 4.';
  if (!wholeInRange(config.blessMinutes, blessMinutes)) errors.blessMinutes = '1 to 240 minutes.';
  return errors;
};

/** Moving a ferret is a rule, not a layer: its numbers are checked whenever it is on, whatever spends. */
const autoMoveErrors = (config: WardenConfig): WardenFormErrors => {
  const moving = config.autoMove;
  if (!moving.enabled) return {};
  const { moveWaitMinutes, movesPerHour, minHeadroomPercent } = WARDEN_FORM_LIMITS;
  return {
    ...(wholeInRange(moving.waitMinutes, moveWaitMinutes)
      ? {}
      : { moveWaitMinutes: `${moveWaitMinutes.min} to ${moveWaitMinutes.max} minutes.` }),
    ...(wholeInRange(moving.maxMovesPerHour, movesPerHour)
      ? {}
      : { movesPerHour: `${movesPerHour.min} to ${movesPerHour.max}.` }),
    ...(wholeInRange(moving.minHeadroomPercent, minHeadroomPercent)
      ? {}
      : { minHeadroomPercent: `${minHeadroomPercent.min} to ${minHeadroomPercent.max} percent.` }),
  };
};

export const hasWardenFormErrors = (errors: WardenFormErrors): boolean => Object.keys(errors).length > 0;

/** What can make the Warden move a ferret, in the words the form and the summary use. */
const AUTO_MOVE_TRIGGER_WORDS: Readonly<Record<WardenAutoMoveTrigger, string>> = {
  rate_limited: 'its login hits a usage limit',
  budget_exceeded: 'its login passes its hard spend budget',
  login_ended: 'its login ends',
};

/**
 * The sentence the summary ends with while moving is on: when a ferret is moved, where to, how often, and what
 * happens to its background jobs. Empty while it is off, or while it has no trigger and so can never act.
 */
export const autoMoveSummary = (config: WardenConfig): string => {
  const moving = config.autoMove;
  if (!moving.enabled || moving.when.every(trigger => NOT_ACTIVE_TRIGGERS.includes(trigger))) return '';
  const errors = autoMoveErrors(config);
  // A trigger that is not active yet (`budget_exceeded`) is never promised in the summary, even when the file names it.
  const when = moving.when
    .filter(trigger => !NOT_ACTIVE_TRIGGERS.includes(trigger))
    .map(trigger => AUTO_MOVE_TRIGGER_WORDS[trigger])
    .join(' or ');
  const where =
    moving.targets.length === 0
      ? 'another ready login of the same kind and provider'
      : `the first ready one of ${moving.targets.join(' → ')}`;
  const often =
    errors.movesPerHour === undefined
      ? `at most ${moving.maxMovesPerHour === 1 ? 'once' : `${moving.maxMovesPerHour} times`} an hour`
      : '(fix) times an hour';
  // The forced stop is not built (a declared GAP): the summary never promises it. The wait is real, for a move the Warden makes by itself.
  const waits = errors.moveWaitMinutes === undefined ? `${moving.waitMinutes} minutes` : '(fix) minutes';
  const jobs = `Its background jobs are not stopped by the Warden yet: it waits ${waits} for them to end by itself, then names them and does not move the ferret while background jobs that block the move are running.`;
  return ` When ${when}, a ferret is moved to ${where} — same chat, same task — ${often}. ${jobs}`;
};

/** Ticks one login on or off the owner's move list; a login ticked on goes last, so the list keeps its order. */
export const toggledMoveTarget = (config: WardenConfig, wrapper: string, on: boolean): WardenConfig => {
  const others = config.autoMove.targets.filter(target => target !== wrapper);
  return { ...config, autoMove: { ...config.autoMove, targets: on ? [...others, wrapper] : others } };
};

const money = (amount: number): string => `$${amount.toFixed(2)}`;
const pct = (fraction: number): string => `${Math.round(fraction * 100)}%`;

/** `a`, `a and b`, `a, b and c`. */
const sentenceList = (items: readonly string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** What an investigation's verdict may do alone. Closing a leftover is a rule, never a verdict. */
const ACT_ALONE_WORDS: Readonly<
  Record<Exclude<keyof WardenMayActAlone, 'closeLeftovers' | 'cleanUpWorktrees' | 'kill'>, string>
> = {
  nudge: 'nudge',
  resume: 'resume or revive',
  restart: 'restart a dead or frozen process',
  failover: 'fail over to the next login',
  stop: 'stop',
};

/**
 * The machine default runtime the daemon stands in when the owner chose no login, or undefined when it
 * stood in none (a login was chosen, or the machine has no default, or the daemon predates the fact).
 */
export const wardenMachineDefaultLogin = (view: Pick<WardenConfigView, 'accounts' | 'login'>): string | undefined =>
  view.login?.source === 'machine_default' ? view.accounts[0]?.agent : undefined;

/**
 * The plain-English sentence under the form: what these settings will do, and what they may spend.
 * `machineDefault` names the login an empty failover order runs on; without one it is "no login".
 */
export const wardenSummary = (config: WardenConfig, hasJevKey: boolean, machineDefault?: string): string => {
  if (!config.enabled) return 'The Warden is off. Nothing watches your ferrets, and nothing spends money.';
  return `${layerSummary(config, hasJevKey, machineDefault)}${autoMoveSummary(config)}`;
};

/** What the rules and the two layers do with a flag, and what they may spend. */
const layerSummary = (config: WardenConfig, hasJevKey: boolean, machineDefault?: string): string => {
  const every = `Every ${config.intervalMinutes} min the rules flag trouble`;
  const { jev, llm } = config.layers;
  if (!jev && !llm) return `${every} and show it to you. No AI runs and nothing is spent.`;
  const errors = wardenFormErrors(config);
  const own = (Object.keys(ACT_ALONE_WORDS) as (keyof typeof ACT_ALONE_WORDS)[])
    .filter(action => config.mayActAlone[action])
    .map(action => ACT_ALONE_WORDS[action]);
  const acts =
    own.length === 0
      ? 'Every verdict waits for you'
      : `When an investigation’s verdict says so, it may ${sentenceList(own)} on its own`;
  const stop = config.mayActAlone.stop ? '' : '; stopping always asks you first';
  const head = config.accounts[0];
  const model = head?.model === undefined ? '' : `${head.model} `;
  // The login as written: the summary names what the owner picked, never a shortened form.
  const order =
    config.accounts.length > 0 ? config.accounts.map(account => account.agent) : [machineDefault ?? 'no login'];
  const atATime =
    errors.maxAssignedWardens === undefined ? `${config.maxAssignedWardens} at a time` : '(fix) at a time';
  const rotation =
    order.length < 2
      ? ''
      : config.failover.policy === 'round_robin'
        ? `; taking turns ${order.join(' → ')}`
        : `; failover ${order.join(' → ')}`;
  const investigation = `a read-only ${model}investigation on ${order[0]} (${config.investigation.effort} effort, ${atATime}${rotation})`;
  const invCap = errors.investigationUsdPerDay === undefined ? money(config.caps.investigationUsdPerDay) : '(fix)';
  const jevCap = errors.jevUsdPerDay === undefined ? money(config.caps.jevUsdPerDay) : '(fix)';
  const bless = errors.blessMinutes === undefined ? `${config.blessMinutes} min` : '(fix)';
  const quiet = `A cleared flag is left alone for ${bless}, twice as long each time it is cleared again, up to 4 h.`;
  if (!jev) return `${every}, and every flag gets ${investigation}. ${quiet} Cap: ${invCap}/day. ${acts}${stop}.`;
  const clears = `Jev clears a flag it is at least ${pct(config.guard.threshold)} sure is healthy`;
  if (!llm) {
    const summary = `${every}. ${clears}; every other flag is shown to you, and no investigation runs. ${quiet} Cap: ${jevCap}/day for Jev.`;
    return hasJevKey ? summary : `${summary} Needs a Jev key: until one is added, every flag is shown to you.`;
  }
  const summary = `${every}. ${clears}; anything else, including when it is unsure, goes to ${investigation}. ${quiet} Caps: ${jevCap}/day for Jev and ${invCap}/day for investigations. ${acts}${stop}.`;
  return hasJevKey ? summary : `${summary} Needs a Jev key: until one is added, every flag is investigated.`;
};

/**
 * The smallest PATCH that turns `base` into `next`: every setting that changed, and nothing else. Inside a
 * section (`guard`, `caps` …) only the keys that changed travel — the daemon merges a section key by key
 * — so a save never restates a value the owner did not touch. That matters beyond tidiness: `base` is the
 * version IN EFFECT, and while an edit waits for the owner's confirmation the file says something else.
 * On 2026-10-29 a slider on the guard carried the whole section, Jev's price with it, and would have put
 * a held price correction back to the old one. An untouched setting does not travel at all, so a save
 * cannot loosen what it did not touch either.
 */
export const wardenConfigPatchFrom = (base: WardenConfig, next: WardenConfig): WardenConfigPatch => {
  const patch: Record<string, unknown> = {};
  const sections: ReadonlySet<string> = new Set(WARDEN_CONFIG_SECTIONS);
  for (const key of Object.keys(next) as (keyof WardenConfig)[]) {
    if (same(base[key], next[key])) continue;
    patch[key] = sections.has(key) ? changedKeys(base[key] as object, next[key] as object) : next[key];
  }
  // The near-limit numbers are not offered in the form for now: a save never writes their keys, so a file the form saved can still be read by
  // a version that does not know them (it refuses a file that names one). Only a hand edit, or a direct call to the settings route, writes them.
  const moving = patch.autoMove as Record<string, unknown> | undefined;
  if (moving !== undefined) {
    const rest = Object.fromEntries(Object.entries(moving).filter(([key]) => !BY_HAND_ONLY.has(key)));
    if (Object.keys(rest).length === 0) delete patch.autoMove;
    else patch.autoMove = rest;
  }
  return patch as WardenConfigPatch;
};

/** The `autoMove` numbers a save of the form never writes. */
const BY_HAND_ONLY: ReadonlySet<string> = new Set(['nearLimitPercent', 'nearLimitWorkingPercent']);

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** The keys of one section whose value changed. */
const changedKeys = (base: object, next: object): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(next).filter(([key, value]) => !same((base as Record<string, unknown>)[key], value)),
  );

/** Makes `agent` the investigation login: it moves to the head of the failover order. */
export const withLogin = (config: WardenConfig, account: WardenAccount): WardenConfig => ({
  ...config,
  accounts: [account, ...config.accounts.filter(candidate => candidate.agent !== account.agent)],
});

/** Moves one login up or down the failover order; a move off either end is a no-op. */
export const movedAccount = (config: WardenConfig, index: number, delta: -1 | 1): WardenConfig => {
  const target = index + delta;
  if (target < 0 || target >= config.accounts.length) return config;
  const accounts = [...config.accounts];
  [accounts[index], accounts[target]] = [accounts[target] as WardenAccount, accounts[index] as WardenAccount];
  return { ...config, accounts };
};

/** The investigation efforts the Warden can be given, lowest first. */
export const WARDEN_EFFORTS: readonly WardenEffort[] = ['low', 'medium', 'high'];

/**
 * The efforts an investigation on this login's model can run at (docs/model-catalog.md): the Warden's
 * levels that the chosen model takes, when its login's catalog says — none for a model that takes no
 * effort — and all of them when no catalog says. `modelName` names the model in the sentence that
 * says so.
 */
export function wardenEfforts(
  runtime: PickerAccount | undefined,
  model: string | undefined,
): { readonly efforts: readonly WardenEffort[]; readonly modelName: string } {
  const id = model ?? runtime?.defaultModel ?? undefined;
  const chosen = runtime?.models.find((entry: { readonly id: string }) => entry.id === id);
  const modelName = chosen?.label ?? id ?? 'This model';
  const takes = runtime?.modelCatalog === undefined ? undefined : chosen?.efforts;
  return {
    efforts: takes === undefined ? WARDEN_EFFORTS : WARDEN_EFFORTS.filter(effort => takes.includes(effort)),
    modelName,
  };
}

/**
 * The draft laid on settings that moved while it was being typed: what the person really touched (the patch between the
 * old base and the draft) goes onto the fresh values, one level into a section as the daemon merges it. Everything they did
 * not touch takes the fresh value, so an approved change (a cap raised elsewhere meanwhile) is neither shown over nor
 * carried back by the next save. A list or a plain setting they touched is theirs whole.
 */
export const draftOnFreshBase = (oldBase: WardenConfig, draft: WardenConfig, freshBase: WardenConfig): WardenConfig => {
  const touched = wardenConfigPatchFrom(oldBase, draft) as Record<string, unknown>;
  const sections: ReadonlySet<string> = new Set(WARDEN_CONFIG_SECTIONS);
  const out: Record<string, unknown> = { ...freshBase };
  for (const [key, value] of Object.entries(touched))
    out[key] = sections.has(key)
      ? { ...((freshBase as unknown as Record<string, object>)[key] ?? {}), ...(value as object) }
      : value;
  return out as unknown as WardenConfig;
};

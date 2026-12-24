/**
 * WHICH MODELS CAN RUN HERE, NOW (docs/pack-mode.md § `fy recommend`): every model a runtime on this machine
 * offers, each resolved to the runtime with the most quota headroom that could start it, and why any that
 * cannot start cannot — the ready ones first, then by quota headroom. Nothing is matched against a task: the
 * routing prompt says how to choose, and the asking ferret (or Jev) chooses.
 *
 * "Usable now" is the fleet's own facts, read — never guessed: the runtime is an agent runtime, its CLI is
 * installed, its launcher is one a start can run, its login is signed in with every secret it names, and its
 * quota is not used up.
 *
 * Also the order `fy new --auto` starts in (`automaticOrder`): only the ready models the routing prompt NAMES and does not forbid, in the
 * order it names them. Nothing the prompt does not name is started on its own.
 *
 * Pure: the fleet's facts and the routing prompt in, the list out.
 */
import { budgetResetWords } from '@ferretry/plugin-logins/contract';
import {
  isSupportedHarnessKey,
  type MachineTool,
  type RuntimeView,
  type SupportedHarnessKey,
} from '@ferretry/plugin-runtimes/contract';
import {
  modelVocabulary,
  namedModels,
  type PackCredentialFacts,
  type PackFleetModel,
  type PackModelOption,
  type PackQuota,
  type PackRefusal,
  type PaneLimit,
} from '../../contract/index.ts';
import { QUOTA_RANK, quotaOf } from './quota.ts';
import { usdWords } from './usd.ts';

/** Everything recommend reads about this machine. */
export interface PackFleetFacts {
  readonly runtimes: readonly RuntimeView[];
  readonly credentials: readonly PackCredentialFacts[];
  readonly tools: readonly MachineTool[];
  /**
   * Why a start would refuse to launch a runtime, by its wrapper name — the start's OWN resolution of
   * the published launcher, so "ready" here is a runtime `fy new` can actually launch. Absent: launchable.
   */
  readonly unlaunchable: Readonly<Record<string, string>>;
  /**
   * The logins whose ferrets' panes say they are out of quota, by credential id. Absent: none are. Read
   * from the panes because a spend limit is something only the pane announces.
   */
  readonly paneLimits?: ReadonlyMap<string, PaneLimit> | undefined;
  /** Now, so a quota window whose reset time has passed counts as fresh. Absent: no reset is assumed. */
  readonly now?: string;
  /**
   * The zone a device really reported (Usage's `reportedTimeZone`, read from memory): a budget's end is said in it, then in the
   * budget's own zone, then in UTC (named). Absent: Usage is off or no device has reported. The caller passes it in; nothing here reads a port.
   */
  readonly reportedZone: string | undefined;
}

const refusal = (code: PackRefusal['code'], message: string, remedy?: string): PackRefusal => ({
  code,
  message,
  ...(remedy === undefined ? {} : { remedy }),
});

/** The quota headroom of a runtime's login now. */
const runtimeQuota = (runtime: RuntimeView, facts: PackFleetFacts): PackQuota =>
  quotaOf(
    facts.credentials.find((candidate: PackCredentialFacts) => candidate.id === runtime.credential.id),
    facts.now,
    facts.paneLimits?.get(runtime.credential.id),
  );

/**
 * Why `runtime` cannot start a ferret on `model` now, or `undefined` when it can. Checked in the order
 * a person would fix them: the runtime, its CLI, its login, its quota, then the model.
 */
export function runtimeRefusal(
  runtime: RuntimeView,
  model: string | undefined,
  facts: PackFleetFacts,
): PackRefusal | undefined {
  const name = runtime.name;
  const tool = facts.tools.find(candidate => candidate.harness === runtime.harness);
  if (tool !== undefined && !tool.installed)
    return refusal(
      'cli_missing',
      `${tool.label} is not installed on this machine, so ${name} cannot start.`,
      `Install ${tool.label}, or pick another runtime.`,
    );
  const budget = overBudget(
    facts.credentials.find(candidate => candidate.id === runtime.credential.id),
    facts.reportedZone,
  );
  if (budget !== undefined)
    return refusal(
      'over_budget',
      `${name}'s login (${runtime.credential.id}) ${budget}`,
      'Pick another model; this one is back when the budget resets.',
    );
  const unlaunchable = facts.unlaunchable[runtime.wrapper];
  if (unlaunchable !== undefined)
    return refusal('cli_missing', `${name} cannot be launched: ${unlaunchable}`, 'Pick another runtime.');
  if (runtime.disabled !== undefined)
    return refusal(
      'disabled',
      `${name} cannot launch: ${runtime.launch.available ? 'it is disabled' : runtime.launch.reason}.`,
      'Pick another model.',
    );
  const credential = facts.credentials.find(candidate => candidate.id === runtime.credential.id);
  const missing = credential?.environment?.missingSecrets ?? [];
  if (missing.length > 0)
    return refusal(
      'not_logged_in',
      `${name}'s login needs ${missing.join(', ')}, which is not set.`,
      'Pick another model.',
    );
  if ((credential?.status.word ?? runtime.credential.status) === 'needs_sign_in')
    return refusal(
      'not_logged_in',
      `${name}'s login (${runtime.credential.id}) needs signing in.`,
      'Pick another model.',
    );
  const quota =
    credential === undefined ? undefined : quotaOf(credential, facts.now, facts.paneLimits?.get(runtime.credential.id));
  if (quota?.state === 'exhausted')
    return refusal(
      'out_of_quota',
      `${name}'s login (${runtime.credential.id}) is ${quota.summary}.`,
      'Pick another model.',
    );
  if (!runtime.launch.available)
    return refusal('not_logged_in', `${name} cannot launch: ${runtime.launch.reason}`, 'Pick another model.');
  if (model !== undefined && !offers(runtime, model))
    return refusal('model_unavailable', `${name} does not offer ${model}.`, '`recommend` lists the runtimes that do.');
  return undefined;
}

/**
 * "spent $41.20 of its $40.00 daily trigger on this machine; back at Sat 12:00 AM PDT" (the end in the owner's reported zone, else the budget's, named) — or
 * `undefined` when the login's budget holds nothing. The worse period speaks; a tie goes to the longer.
 */
function overBudget(credential: PackCredentialFacts | undefined, reportedZone: string | undefined): string | undefined {
  const budget = credential?.budget;
  if (budget === undefined || budget.level === 'ok') return undefined;
  const periods = (['weekly', 'daily'] as const).flatMap(period => {
    const view = budget[period];
    return view === undefined || view.level === 'ok' ? [] : [{ period, view }];
  });
  const speaking = periods.find(entry => entry.view.level === budget.level) ?? periods[0];
  if (speaking === undefined) return undefined;
  const { period, view } = speaking;
  const hard = view.level === 'over_hard';
  const limit = (hard ? view.hard : view.trigger) ?? 0;
  // A floor is said as one: the same rule as the budget page's (Logins' `budgetIsFloor`).
  const floor = budget.partial === true || (budget.unpriced ?? 0) > 0;
  return `spent ${floor ? 'at least ' : ''}${usdWords(view.spentUsd)} of its ${usdWords(limit)} ${period} ${hard ? 'hard limit' : 'trigger'} on this machine; back at ${budgetResetWords(Date.parse(view.resetsAt), reportedZone ?? budget.timeZone ?? 'UTC', period)}`;
}

/** Whether a runtime offers a model, from its catalog when its login reads one, else its model set. */
export function offers(runtime: RuntimeView, model: string): boolean {
  if (runtime.models !== undefined)
    return runtime.models.choices.some(choice => choice.id === model) || runtime.models.catalog.customIds;
  return (
    runtime.modelSet.source === 'model-set' &&
    runtime.modelSet.models.some(entry => entry.id === model && entry.available)
  );
}

/** One model one runtime offers, as the list reads it. */
interface Offer {
  readonly runtime: RuntimeView;
  readonly harness: SupportedHarnessKey;
  readonly id: string;
  readonly label: string;
  readonly tier?: PackModelOption['tier'];
  readonly efforts: readonly string[];
}

/** What an agent runtime offers: its catalog's choices, else its model set's available models. */
function offersOf(runtime: RuntimeView): readonly Offer[] {
  // A runtime on a harness Packs has no routing for offers nothing: it is never read as one of the two it knows.
  const harness = runtime.harness;
  if (!isSupportedHarnessKey(harness)) return [];
  if (runtime.models !== undefined)
    return runtime.models.choices.map(choice => ({
      runtime,
      harness,
      id: choice.id,
      label: choice.label,
      ...(choice.tier === undefined ? {} : { tier: choice.tier }),
      efforts: choice.efforts,
    }));
  if (runtime.modelSet.source !== 'model-set') return [];
  return runtime.modelSet.models
    .filter(entry => entry.available)
    .map(entry => ({ runtime, harness, id: entry.id, label: entry.id, efforts: [] }));
}

/** The key one row of the list gathers its offers under: the same model resold is one row. */
const rowKey = (label: string): string => label.trim().toLowerCase();

/** The command that starts a model on a runtime, for a binary called `bin`. */
export function newCommand(bin: string, option: Pick<PackModelOption, 'runtime' | 'model' | 'effort'>): string {
  const effort = option.effort === undefined ? '' : ` --effort ${option.effort}`;
  return `${bin} new --runtime ${option.runtime} --model ${option.model}${effort} --name "<short task title>" "<complete brief>"`;
}

const TIER_ORDER: Readonly<Record<NonNullable<PackModelOption['tier']>, number>> = { best: 0, balanced: 1, fast: 2 };

/** Most headroom first: the band, then the share left (unmeasured counts as all of it). */
const headroom = (left: PackQuota, right: PackQuota): number =>
  QUOTA_RANK[left.state] - QUOTA_RANK[right.state] || (right.leftPercent ?? 100) - (left.leftPercent ?? 100);

/**
 * Every model a runtime here offers, one row each: the runtime with the most headroom among those that could
 * start it now (else the first, with why not), where the routing prompt names it and the effort it names.
 * The ready rows come first, then by quota headroom; the prompt's order, the tier and the label break ties.
 */
export function availableModels(
  facts: PackFleetFacts,
  vocabulary: readonly PackFleetModel[],
  prompt: string,
  bin: string,
): readonly PackModelOption[] {
  const named = new Map<string, { readonly position: number; readonly effort?: string; readonly forbidden?: true }>();
  for (const entry of namedModels(prompt, modelVocabulary(vocabulary))) {
    for (const key of [rowKey(entry.model.label), rowKey(entry.model.id)])
      if (!named.has(key) || (entry.forbidden === true && named.get(key)?.forbidden !== true))
        named.set(key, {
          position: entry.position,
          ...(entry.effort === undefined ? {} : { effort: entry.effort }),
          ...(entry.forbidden === true ? { forbidden: true as const } : {}),
        });
  }
  const groups = new Map<string, Offer[]>();
  for (const offer of facts.runtimes.flatMap(offersOf)) {
    const key = rowKey(offer.label);
    groups.set(key, [...(groups.get(key) ?? []), offer]);
  }
  const rows = [...groups].map(([key, group]): PackModelOption => {
    const checked = group.map((offer, index) => ({
      offer,
      index,
      refusal: runtimeRefusal(offer.runtime, offer.id, facts),
      quota: runtimeQuota(offer.runtime, facts),
    }));
    const ready = checked
      .filter(entry => entry.refusal === undefined)
      .toSorted((left, right) => headroom(left.quota, right.quota) || left.index - right.index);
    const chosen = ready[0] ?? (checked[0] as (typeof checked)[number]);
    const { offer } = chosen;
    const mention = named.get(key) ?? named.get(rowKey(offer.id));
    const effort = mention?.effort !== undefined && offer.efforts.includes(mention.effort) ? mention.effort : undefined;
    const base = {
      ...(offer.runtime.models === undefined ? {} : { provider: offer.runtime.models.catalog.id }),
      model: offer.id,
      modelLabel: offer.label,
      harness: offer.harness,
      ...(offer.tier === undefined ? {} : { tier: offer.tier }),
      efforts: [...offer.efforts],
      runtime: offer.runtime.name,
      ...(offer.runtime.label === undefined ? {} : { runtimeLabel: offer.runtime.label }),
      runtimes: new Set(group.map(entry => entry.runtime.name)).size,
      quota: chosen.quota,
      ...(mention === undefined || mention.forbidden === true ? {} : { named: mention.position }),
      ...(mention?.forbidden === true ? { forbidden: true as const } : {}),
      ...(effort === undefined ? {} : { effort }),
    };
    return chosen.refusal === undefined
      ? { ...base, ready: true, command: newCommand(bin, { runtime: offer.runtime.name, model: offer.id, effort }) }
      : { ...base, ready: false, refusal: chosen.refusal };
  });
  return rows.toSorted(
    (left, right) =>
      Number(right.ready) - Number(left.ready) ||
      headroom(left.quota, right.quota) ||
      (left.named ?? Number.MAX_SAFE_INTEGER) - (right.named ?? Number.MAX_SAFE_INTEGER) ||
      (left.tier === undefined ? 3 : TIER_ORDER[left.tier]) - (right.tier === undefined ? 3 : TIER_ORDER[right.tier]) ||
      left.modelLabel.localeCompare(right.modelLabel),
  );
}

/**
 * The order `fy new --auto` starts in: the ready models the routing prompt NAMES and does not forbid, in the order it
 * names them. Nothing else is ever started on its own: a model the prompt never names (or says "never" about, for its
 * cost) is at most listed by `fy recommend` with its command. An empty order is a refusal, not a fallback.
 */
export function automaticOrder(available: readonly PackModelOption[]): readonly PackModelOption[] {
  return available
    .filter(option => option.ready && option.forbidden !== true && option.named !== undefined)
    .toSorted((left, right) => (left.named ?? 0) - (right.named ?? 0));
}

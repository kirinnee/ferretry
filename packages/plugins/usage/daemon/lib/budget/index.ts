import type { FerretSummary, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';
import { epochMs, instantFromEpochMs } from '@ferretry/std';
import {
  BUDGET_PERIODS,
  type Budget,
  type BudgetLimit,
  type BudgetPeriod,
  BudgetReached,
  type BudgetSpan,
  type BudgetsView,
  budgetLevel,
  budgetResetWords,
  budgetSpan,
  type FerretBudgetsView,
  type LoginBudget,
  LoginIdSchema,
  LoginPaused,
  type LoginPause,
  LoginResumed,
  PAUSE_TOLD_STATE,
  PAUSES_STATE,
  type Pause,
  pausePhrase,
  periodPause,
  strongerPause,
  USAGE_CONFIG,
  usdWords,
  worseBudgetLevel,
} from '../../../contract/index.ts';
import type { Pricer } from '../pricing/pricer.ts';
import { type MeteredSpend, spendMeter } from './meter.ts';

type Pauses = Readonly<Record<string, Pause>>;
type Counted = MeteredSpend & { readonly span: BudgetSpan; readonly limit: BudgetLimit };
interface Measured {
  readonly spend: Partial<Readonly<Record<BudgetPeriod, Counted>>>;
  readonly view: LoginBudget;
  readonly pause: Pause | undefined;
}

const usdOf = ({ usdMicros }: MeteredSpend): number => usdMicros / 1_000_000;
const byName = <Value>(record: Readonly<Record<string, Value>>): readonly [string, Value][] =>
  Object.entries(record).toSorted(([left], [right]) => (left < right ? -1 : 1));

/** One login's budget against what its ferrets spent. */
function measure(
  budget: Budget,
  spentIn: (span: BudgetSpan) => MeteredSpend,
  nowMs: number,
  zone: { readonly timeZone: string; readonly timeZoneSet: boolean },
): Omit<Measured, 'view'> & { readonly view: Omit<LoginBudget, 'measured'> } {
  const counted = BUDGET_PERIODS.flatMap(period => {
    const limit = budget[period];
    if (limit === undefined) return [];
    const span = budgetSpan(period, nowMs, zone.timeZone);
    return [{ period, limit, span, ...spentIn({ ...span, endMs: Math.min(span.endMs, nowMs + 1) }) }];
  });
  const levels = counted.map(entry => budgetLevel(entry.limit, usdOf(entry)));
  return {
    spend: Object.fromEntries(counted.map(entry => [entry.period, entry])),
    pause: counted
      .map(entry => periodPause(entry.period, entry.limit, usdOf(entry), entry.span, zone.timeZone))
      .reduce(strongerPause, undefined),
    view: {
      ...zone,
      ...Object.fromEntries(
        counted.map(({ period, limit, span, ...spend }, at) => [
          period,
          {
            ...limit,
            spentUsd: Math.round(usdOf(spend) * 100) / 100,
            level: levels[at],
            startsAt: instantFromEpochMs(span.startMs),
            resetsAt: instantFromEpochMs(span.endMs),
          },
        ]),
      ),
      level: levels.reduce(worseBudgetLevel, 'ok'),
      unpriced: Math.max(0, ...counted.map(entry => entry.unpriced)),
      ...(counted.some(entry => entry.partial) ? { partial: true } : {}),
    },
  };
}

interface Reached {
  readonly login: string;
  readonly period: BudgetPeriod;
  readonly over: Counted & { readonly hard: number };
  readonly timeZone: string;
}

/** What the owner reads once a login passes its hard limit, and what to do about it. */
function reachedNotice(
  { login, period, over, timeZone }: Reached,
  stopped: readonly FerretSummary[],
  failed: readonly FerretSummary[],
  other: string | undefined,
  machine: string,
) {
  const span = period === 'daily' ? 'today' : 'this week';
  const spent = `${usdWords(usdOf(over))} ${span} on ${machine}, past its ${usdWords(over.hard)} hard limit`;
  const names = (ferrets: readonly FerretSummary[]): string => ferrets.map(ferret => `:${ferret.name}`).join(', ');
  const stoppedWords =
    stopped.length === 0 ? 'No ferret was running on it.' : `Stopped, with their turns saved: ${names(stopped)}.`;
  const next =
    stopped.length + failed.length === 0
      ? `Start new work on another login, such as ${other ?? 'one within its budget'}.`
      : `To carry on now, start the same work on another login${other === undefined ? '' : `, such as ${other}`}. Ferretry does not move them for you.`;
  return {
    ref: `budget:${login}:${period}:${instantFromEpochMs(over.span.endMs)}`,
    title: `${login} hit its hard limit`,
    summary: `${login} spent ${spent}.`,
    body: [
      `Login "${login}" spent ${spent}. ${stoppedWords}`,
      ...(failed.length === 0 ? [] : [`Could not stop yet (tried again every minute): ${names(failed)}.`]),
      `The budget resets ${budgetResetWords(over.span.endMs, timeZone)}.`,
      next,
      'Or wait for the reset and resume them with `fy resume <id>`.',
      'Or raise the limit in usage.yaml (a raise waits for your confirmation).',
    ].join('\n'),
  };
}

/**
 * The owner's budgets, measured every minute. Past its trigger a login takes no new ferret; past its hard limit its
 * ferrets are stopped too. Nothing here starts, moves or spends a ferret.
 */
export function buildBudgets(deps: {
  readonly kernel: Pick<KernelPorts, 'clock' | 'config' | 'events' | 'state'>;
  readonly ferrets: Pick<FerretsApi, 'list' | 'mayTouch' | 'stop' | 'turnUsage'>;
  readonly logins: Pick<LoginsApi, 'list'>;
  readonly prices: () => Promise<Pricer>;
  readonly hostTimeZone: () => string;
}) {
  const { kernel, ferrets, logins } = deps;
  const meter = spendMeter(ferrets, deps.prices);
  const configured = (): Readonly<Record<string, Budget>> => kernel.config.file(USAGE_CONFIG)?.budgets ?? {};

  let measured: ReadonlyMap<string, Measured> = new Map();
  let pauses: Pauses = {};
  /** Pauses read back at start, held until their login has been measured whole. */
  const restored = new Map<string, Pause>();
  let recordDamaged = false;
  /** What was last said on the event bus and written to disk. */
  let published: { readonly pauses: Pauses; readonly key: string | undefined } = { pauses: {}, key: undefined };
  const told = new Set<string>();

  const publish = async (): Promise<void> => {
    const key = JSON.stringify(byName(pauses));
    if (key === published.key) return;
    const written = await kernel.state
      .write(PAUSES_STATE, { pauses })
      .then(() => true)
      .catch(() => false);
    recordDamaged &&= !written;
    for (const [login, { level, period }] of Object.entries(pauses))
      if (published.pauses[login]?.level !== level) kernel.events.publish(LoginPaused, { login, level, period });
    for (const login of Object.keys(published.pauses))
      if (pauses[login] === undefined) kernel.events.publish(LoginResumed, { login });
    published = { pauses, key };
  };

  /** Another login of the same harness that is not paused. */
  const alternativeTo = async (login: string): Promise<{ readonly machine: string; readonly other?: string }> => {
    const list = await logins.list().catch(() => undefined);
    if (list === undefined) return { machine: 'this machine' };
    const harness = list.logins.find(candidate => candidate.id === login)?.harness;
    const [other] = list.logins
      .filter(candidate => candidate.id !== login && candidate.harness === harness && candidate.disabled === undefined)
      .map(candidate => candidate.id as string)
      .filter(id => (pauses[id]?.resetsAtMs ?? 0) <= kernel.clock.nowMs())
      .sort();
    return { machine: list.machine, ...(other === undefined ? {} : { other }) };
  };

  /** Told once for each login and period, a restart included. */
  const tell = async (reached: Reached, stopped: readonly FerretSummary[], failed: readonly FerretSummary[]) => {
    const { login, period, over } = reached;
    const key = `${login}|${period}|${instantFromEpochMs(over.span.startMs)}`;
    if (told.has(key)) return;
    const file = await kernel.state.read(PAUSE_TOLD_STATE).catch(() => undefined);
    const before = file?.ok === true ? (file.value?.told ?? []) : [];
    if (!before.includes(key)) {
      const [newest] = (await ferrets.list())
        .filter(ferret => ferret.login === login)
        .toSorted((left, right) => epochMs(right.stateAt) - epochMs(left.stateAt));
      const about = stopped[0] ?? failed[0] ?? newest;
      if (about === undefined) return;
      const { machine, other } = await alternativeTo(login);
      const notice = reachedNotice(reached, stopped, failed, other, machine);
      kernel.events.publish(BudgetReached, { ...notice, login: LoginIdSchema.parse(login), period, ferret: about.id });
      const recent = before.filter(
        entry => Date.parse(entry.split('|')[2] ?? '') >= over.span.startMs - 14 * 86_400_000,
      );
      await kernel.state.write(PAUSE_TOLD_STATE, { told: [...recent, key] }).catch(() => undefined);
    }
    told.add(key);
  };

  const enforce = async (login: string, { spend, view }: Measured): Promise<void> => {
    const period = (['weekly', 'daily'] as const).find(name => view[name]?.level === 'over_hard');
    const over = period === undefined ? undefined : spend[period];
    if (period === undefined || over?.limit.hard === undefined) return;
    const stopped: FerretSummary[] = [];
    const failed: FerretSummary[] = [];
    for (const ferret of await ferrets.list())
      if (ferret.login === login && ferret.state !== 'stopped')
        await ferrets.stop(ferret.id, 'polite').then(
          () => stopped.push(ferret),
          () => failed.push(ferret),
        );
    await tell({ login, period, over: { ...over, hard: over.limit.hard }, timeZone: view.timeZone }, stopped, failed);
  };

  const measureAll = async (): Promise<void> => {
    const timeZone = kernel.config.file(USAGE_CONFIG)?.timeZone;
    const zone = { timeZone: timeZone ?? deps.hostTimeZone(), timeZoneSet: timeZone !== undefined };
    const budgets = byName(configured());
    const nowMs = kernel.clock.nowMs();
    if (budgets.length > 0)
      await meter.refresh(budgetSpan('weekly', nowMs, zone.timeZone).startMs, new Set(budgets.map(([login]) => login)));
    measured = new Map(
      budgets.map(([login, budget]) => {
        const found = measure(budget, span => meter.spent(login, span), nowMs, zone);
        return [login, { ...found, view: { ...found.view, measured: meter.measured() } }];
      }),
    );
    const next: Record<string, Pause> = {};
    for (const [login, { pause }] of measured) if (pause !== undefined) next[login] = pause;
    // A sum that is only a floor cannot lift a pause that was in force before the restart.
    for (const [login, pause] of restored)
      if (measured.get(login)?.view.partial === true && pause.resetsAtMs > nowMs) next[login] ??= pause;
      else restored.delete(login);
    pauses = next;
    try {
      await publish();
    } finally {
      // Limits are enforced even when saying so failed.
      for (const [login, found] of measured)
        if (found.view.level === 'over_hard') await enforce(login, found).catch(() => undefined);
    }
  };

  const pauseOf = (login: string): LoginPause | undefined => {
    const pause = pauses[login];
    const id = LoginIdSchema.safeParse(login);
    return pause === undefined || !id.success ? undefined : { login: id.data, pause, phrase: pausePhrase(pause) };
  };

  return {
    /** Reads back the pauses the last run was holding, before the first measure. */
    restore: async (): Promise<void> => {
      const file = await kernel.state.read(PAUSES_STATE).catch(() => undefined);
      recordDamaged = file?.ok !== true;
      if (file?.ok !== true || published.key !== undefined) return;
      const held = Object.entries(file.value?.pauses ?? {}).filter(
        ([, pause]) => pause.resetsAtMs > kernel.clock.nowMs(),
      );
      for (const [login, pause] of held) restored.set(login, pause);
      pauses = Object.fromEntries(held);
    },
    /** A failed measure leaves the last one standing; the next minute tries again. */
    tick: async (): Promise<void> => await measureAll().catch(() => undefined),
    view: (login: string): LoginBudget | undefined => measured.get(login)?.view,
    pauseOf,
    pauses: (): readonly LoginPause[] => Object.keys(pauses).flatMap(login => pauseOf(login) ?? []),
    /** Why a start on this login is refused now. */
    refusal: (login: string): string | undefined => {
      const pause = pauses[login];
      if (pause !== undefined) return `login "${login}" is paused: ${pausePhrase(pause)}`;
      // A damaged record is not "nothing paused": a budgeted login waits for one measure.
      return recordDamaged && configured()[login] !== undefined
        ? `login "${login}" has a budget and the record of pauses is damaged; it is measured again within a minute`
        : undefined;
    },
    standings: (): BudgetsView => ({
      budgets: Object.keys(configured()).flatMap(name => {
        const budget = measured.get(name)?.view;
        const login = LoginIdSchema.safeParse(name);
        const pause = pauseOf(name);
        if (budget === undefined || !login.success) return [];
        return [{ login: login.data, budget, ...(pause === undefined ? {} : { pause }) }];
      }),
    }),
    /** A ferret learns only whether the logins its own lineage runs on are paused: every sum is over other ferrets too. */
    standingsFor: async (caller: FerretSummary['id']): Promise<FerretBudgetsView> => {
      const used = new Set<string | undefined>(
        (await ferrets.list().catch(() => []))
          .filter(ferret => ferrets.mayTouch(caller, ferret.id))
          .map(ferret => ferret.login),
      );
      return {
        budgets: Object.keys(configured()).flatMap(name => {
          const login = LoginIdSchema.safeParse(name);
          return login.success && used.has(name) ? [{ login: login.data, paused: pauseOf(name) !== undefined }] : [];
        }),
      };
    },
  };
}

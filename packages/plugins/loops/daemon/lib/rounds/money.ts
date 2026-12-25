/** Money admission is a pure read of membership and Usage's figures. It never maintains a running total. */
import type { EffectiveLimits, Limit } from '../../../contract/effective.ts';
import type { LoopMoneyRefusal } from '@ferretry/core-ferrets/contract';
import type { IncompleteBecause } from '@ferretry/plugin-usage/contract';
import {
  MONEY_RESERVE_USD,
  moneyClosedKeptSentence,
  moneyKeptSentence,
  moneyLimitSentence,
  moneyNearSentence,
  moneyOldSpendSentence,
  moneyInnerAgentsSentence,
  moneyInnerAgentsStopSentence,
  moneyOldSpendStopSentence,
  moneyPriceListStopSentence,
  moneySettingsStopSentence,
  moneySettingsWaitSentence,
} from '../../../contract/money-words.ts';
import { ferretWho, spendNotReadWords, spendStopWords } from '../../../contract/ferret-words.ts';

/** The id of the stand-in session that says the settings of the limits cannot be read (its `unknown` is the file's name). */
export const SETTINGS_UNAVAILABLE = 'settings-unavailable';
export const MONEY_UNKNOWN_GRACE_MS = 5 * 60_000;
const MICROS = 1_000_000;

export interface MoneyRun {
  readonly task: string;
  readonly generation: number;
  readonly project: string;
  readonly startedAt: number;
}

/** One distinct session, including descendants and sessions of earlier generations. */
export interface MoneySession {
  readonly id: string;
  /** Its call name, for the sentences that name it to a person or a lead (never the bare id). */
  readonly name?: string;
  readonly task: string;
  readonly generation: number;
  readonly project: string;
  readonly startedAt: number;
  /** null includes an admitted start whose record has not landed yet. */
  readonly endedAt: number | null;
  readonly live: boolean;
  /** Missing is unknown; even a partial read's known floor can already enforce a stop. */
  readonly usdMicros?: number;
  readonly unknown?: string;
  /**
   * The figure of a RUNNING ferret is old (its read is older than 75 seconds, or has no time): `usdMicros` stays as a floor that still
   * counts and may stop the run, but what it spends now is unknown. `incompleteBecause`: Usage says the price list is the reason.
   */
  readonly stale?: true;
  /** Usage's NAMED reason the figure is a floor or old (never its sentence); the words are made from it, an unknown word gets the general one. */
  readonly incompleteBecause?: IncompleteBecause;
  /** Closed memberships can no longer spend for this run; an uncertain final figure holds one reserve. */
  readonly closed?: boolean;
  readonly finalPartial?: boolean;
  readonly finalPending?: boolean;
  /** 1 once the owner took this ferret out of the run with a proof: it never blocks its own task again. */
  readonly detached?: number;
}

export type MoneyScope = 'run' | 'task-day' | 'project-day' | 'machine-day';
interface MoneyBound {
  readonly scope: MoneyScope;
  readonly limit: Limit;
  readonly usedUsd: number;
  readonly reservedUsd: number;
  /** How many of THIS run's own members hold a reserve inside this bound (the reserves of other runs are not counted). */
  readonly ownHeld: number;
  /** Members that LEFT with a partial figure inside this bound, of any run: their reserve cannot go before the day turns (they never pass). */
  readonly closedHeld: number;
  /** The same, of OTHER runs only (this run's own are in `ownHeld`). */
  readonly otherClosedHeld: number;
}

export type MoneyDecision =
  | { readonly kind: 'allow'; readonly unknownForMs: 0; readonly leftUsd?: number }
  | {
      readonly kind: 'refuse' | 'stop';
      readonly sentence: string;
      readonly unknownForMs: number;
      readonly bound?: MoneyBound;
      readonly unknown?: true;
      readonly observeUnknown?: true;
      readonly refusal: LoopMoneyRefusal;
      /** A stop made just under the limit: it stops THIS run only, whatever the scope of the limit. */
      readonly onlyThisRun?: true;
      /** Just under a limit, but a member of this run still lives: the caller waits for it (at most one role time) and then asks again with `liveWaitedOut`. */
      readonly tightWaits?: true;
    };

export interface MoneyInput {
  readonly run: MoneyRun;
  readonly runs: readonly MoneyRun[];
  readonly sessions: readonly MoneySession[];
  readonly limits: EffectiveLimits;
  readonly now: number;
  /** Absent when Usage cannot establish its day. Only a known run figure may then trigger an amount stop. */
  readonly day?: { readonly startMs: number; readonly endMs: number };
  readonly start: boolean;
  /** Only time observed while this daemon runs; a restart must not book its time switched off. */
  readonly unknownForMs: number;
  readonly reserveUsd?: number;
  /** The runner's own check (`mayStart`): just under a limit, with nobody working, it makes the ordinary stop. Never the door's answer to a start. */
  readonly settleTight?: boolean;
  /** A member that still lives has been waited for long enough: it no longer keeps the just-under-the-limit stop from being made. */
  readonly liveWaitedOut?: boolean;
  /** How many looks in a row found a figure of this run old. The stop for old figures needs two, with a read asked for between them. */
  readonly staleLooks?: number;
}

/** Whether a member holds a reserve: it lives, its final read is pending, it is unread, or it was closed with a partial figure. */
const holdsReserve = (session: MoneySession): boolean =>
  session.live ||
  session.finalPending === true ||
  (!session.closed && session.unknown !== undefined) ||
  (session.closed === true && session.finalPartial === true && session.usdMicros !== undefined);

/** A member that left with a partial figure: its reserve stays until the day turns, whatever happens to anybody else. */
const closedPartial = (session: MoneySession): boolean =>
  session.closed === true && session.finalPartial === true && session.usdMicros !== undefined;

/**
 * Why the spend is not known, said about the members that kept it from being known: a reason that needs a person (a model with no price)
 * goes first and keeps its words after the ferret's name; the rest is "we do not know yet what peggie has spent" (a closed ferret that never
 * got a final figure says it will not be read again). The call name stands where one is known, else the id in backticks.
 */
function unreadWords(blamed: readonly MoneySession[], stopNow: boolean): string {
  const person = blamed.find(session => !NOT_READ.test(session.unknown ?? '') && session.closed !== true);
  if (person !== undefined) {
    const words = `${ferretWho(person.name, person.id)}: ${person.unknown ?? ''}`;
    return stopNow
      ? `Stopped because spend could not be read for five minutes. ${words}`
      : `No new ferret may start until spend is known. ${words}`;
  }
  const whos = blamed.map(session => ferretWho(session.name, session.id));
  return stopNow ? spendStopWords(whos) : `No new ferret may start until spend is known. ${spendNotReadWords(whos)}`;
}

/** A note that only says "not read yet" (Usage's, in its own words) becomes the plain sentence about all such ferrets; another reason stays, after the name. */
const NOT_READ = /^$|not read yet|background reader|has not been read|final spend of/iu;

const sameRun = (a: Pick<MoneyRun, 'task' | 'generation'>, b: Pick<MoneyRun, 'task' | 'generation'>): boolean =>
  a.task === b.task && a.generation === b.generation;

/** Whole cost on every local day the session overlaps: a midnight crossing never undercounts. */
const moneyOnDay = (session: MoneySession, day: NonNullable<MoneyInput['day']>): boolean =>
  session.startedAt < day.endMs && (session.endedAt === null || session.endedAt >= day.startMs);

export function decideMoney(input: MoneyInput): MoneyDecision {
  const { run, limits, day } = input;
  // A root may appear both in round_roles and the immutable member table. Count it exactly once.
  const sessions = [
    ...new Map(
      input.sessions.map(session => [`${session.id}:${session.task}:${String(session.generation)}`, session]),
    ).values(),
  ];
  // Broad scopes first: a machine day also caps the effective project/task values, but must stop EVERY affected run.
  const scopes: [MoneyScope, Limit, (session: MoneySession) => boolean][] = [
    ['run', limits.runUsd, session => sameRun(session, run)],
  ];
  if (day !== undefined)
    scopes.unshift(
      ['machine-day', limits.machineUsdPerDay, session => moneyOnDay(session, day)],
      ['project-day', limits.projectUsdPerDay, session => session.project === run.project && moneyOnDay(session, day)],
    );
  if (day !== undefined)
    scopes.push(['task-day', limits.loopUsdPerDay, session => session.task === run.task && moneyOnDay(session, day)]);
  let unknown = day === undefined ? 'Usage’s day and spend could not be read.' : undefined;
  /** Every member that kept the spend from being known, in the order met. */
  const blamed: MoneySession[] = [];
  const blame = (session: MoneySession): void => {
    if (!blamed.some(each => each.id === session.id)) blamed.push(session);
    unknown ??= 'Spend is not known.';
  };
  let observed = day === undefined;
  const bounds: MoneyBound[] = scopes.map(([scope, limit, concerns]) => {
    const members = sessions.filter(concerns);
    for (const session of members) {
      if (session.unknown === undefined && session.usdMicros !== undefined) continue;
      if (session.closed) {
        if (session.usdMicros === undefined && session.task === run.task && input.start && session.detached !== 1)
          blame(session);
        continue;
      }
      if (session.task === run.task) {
        observed = true;
        blame(session);
      } else if (input.start) blame(session);
    }
    return {
      scope: limit.setBy === 'spec' ? 'run' : scope,
      limit,
      usedUsd: members.reduce((sum, session) => sum + (session.usdMicros ?? 0), 0) / MICROS,
      reservedUsd:
        Math.min(input.reserveUsd ?? MONEY_RESERVE_USD, limit.value / 10) *
        (members.filter(holdsReserve).length + (input.start ? 1 : 0)),
      ownHeld: members.filter(session => sameRun(session, run) && holdsReserve(session)).length,
      closedHeld: members.filter(closedPartial).length,
      otherClosedHeld: members.filter(session => !sameRun(session, run) && closedPartial(session)).length,
    };
  });
  // Enforce an already-known floor even when some other spend is unknown.
  const spent = bounds.find(bound => bound.usedUsd >= bound.limit.value);
  if (spent !== undefined)
    return {
      kind: 'stop',
      bound: spent,
      unknownForMs: input.unknownForMs,
      refusal: spent.scope.endsWith('-day')
        ? { kind: 'later', scope: spent.scope, laterAtMs: day!.endMs }
        : { kind: 'needs-yes', scope: spent.scope },
      sentence: moneyLimitSentence(spent.scope, spent.usedUsd, spent.limit.value, spent.limit.setBy),
    };
  if (unknown !== undefined) {
    // Old figures are told in their own true words; the stop for them needs two looks in a row (one slow look on a busy computer is no
    // reason to stop work). A figure over its limit never gets here: it stopped above, old or not.
    const oldOnes = blamed[0]?.stale === true ? blamed.filter(each => each.stale === true) : [];
    const names = oldOnes.map(each => ferretWho(each.name, each.id));
    const settingsFile = blamed.find(each => each.id === SETTINGS_UNAVAILABLE)?.unknown;
    const innerOnes = blamed.filter(each => each.incompleteBecause === 'inner-agents');
    const graceOver = observed && input.unknownForMs >= MONEY_UNKNOWN_GRACE_MS;
    const stopNow = graceOver && (oldOnes.length === 0 || (input.staleLooks ?? 0) >= 2);
    return {
      kind: stopNow ? 'stop' : 'refuse',
      unknown: true,
      ...(observed ? { observeUnknown: true as const } : {}),
      // Unread spend passes by itself while it is only waited for; after five minutes it is a stop and final.
      refusal: stopNow ? { kind: 'unknown' } : { kind: 'unknown', passes: true },
      unknownForMs: input.unknownForMs,
      sentence:
        settingsFile !== undefined
          ? stopNow
            ? moneySettingsStopSentence(settingsFile)
            : moneySettingsWaitSentence(settingsFile)
          : innerOnes.length > 0
            ? stopNow
              ? moneyInnerAgentsStopSentence(innerOnes.map(each => ferretWho(each.name, each.id)))
              : moneyInnerAgentsSentence(innerOnes.map(each => ferretWho(each.name, each.id)))
            : oldOnes.length > 0
              ? stopNow
                ? oldOnes.some(each => each.incompleteBecause === 'price-list')
                  ? moneyPriceListStopSentence(names)
                  : moneyOldSpendStopSentence(names)
                : moneyOldSpendSentence(names)
              : unreadWords(blamed, stopNow),
    };
  }
  if (!input.start) return { kind: 'allow', unknownForMs: 0 };
  if (day === undefined) throw new Error('An unknown day must have refused before counting runs.');
  const dayRuns = [
    ...new Map(input.runs.map(each => [`${each.task}:${String(each.generation)}`, each])).values(),
  ].filter(each => each.startedAt >= day.startMs && each.startedAt < day.endMs);
  const counts: readonly [number, Limit, string][] = [
    [dayRuns.filter(each => each.task === run.task).length, limits.loopRunsPerDay, 'this task'],
    [dayRuns.filter(each => each.project === run.project).length, limits.projectRunsPerDay, 'this project'],
    [dayRuns.length, limits.machineRunsPerDay, 'this machine'],
  ];
  // An existing run consumes its slot already. Additional roles do not consume another run.
  if (!dayRuns.some(each => sameRun(each, run)))
    for (const [count, limit, who] of counts)
      if (count >= limit.value)
        return {
          kind: 'refuse',
          unknownForMs: 0,
          refusal: { kind: 'later', laterAtMs: day.endMs },
          sentence: `${who[0]?.toUpperCase()}${who.slice(1)} has used its ${String(limit.value)} runs for today. No new run may start until the day starts again.`,
        };
  // Just under a limit with nobody working for this run: the figure cannot change, a missing seat has no time limit, and the next ferret's
  // ONE reserve no longer fits. Waiting would stand the loop still for good with nobody asked, so it is the ordinary stored stop, for this run
  // only (other runs under the same day limit go on; their own stop comes when it is their turn). While a member lives, or only the reserves
  // of other runs fill the limit, the start waits as before.
  // Only a member that can still CHANGE its figure is worked for: one that left with a partial figure never will (it keeps its reserve all day),
  // so a run whose own ferrets were all taken out or ended does not wait 45 minutes for nobody.
  const working = sessions.some(session => sameRun(session, run) && holdsReserve(session) && !closedPartial(session));
  // The seat that is asked for needs one reserve, and so does every member of THIS run that still holds one (an idle reviewer's terminal, a
  // member closed with a partial figure): what is used never falls, so when those fill the limit the loop is as stuck as with no room at
  // all. The reserves of OTHER runs stay out of it: they are let go of, and the start passes.
  const tightBound =
    input.settleTight === true
      ? bounds.find(
          bound =>
            bound.usedUsd < bound.limit.value &&
            bound.usedUsd +
              Math.min(input.reserveUsd ?? MONEY_RESERVE_USD, bound.limit.value / 10) *
                (1 + bound.ownHeld + bound.otherClosedHeld) >=
              bound.limit.value,
        )
      : undefined;
  const tight = working && input.liveWaitedOut !== true ? undefined : tightBound;
  if (tight !== undefined)
    return {
      kind: 'stop',
      bound: tight,
      unknownForMs: 0,
      onlyThisRun: true,
      refusal: tight.scope.endsWith('-day')
        ? { kind: 'later', scope: tight.scope, laterAtMs: day.endMs }
        : { kind: 'needs-yes', scope: tight.scope },
      sentence:
        tight.usedUsd + Math.min(input.reserveUsd ?? MONEY_RESERVE_USD, tight.limit.value / 10) < tight.limit.value
          ? tight.closedHeld > 0
            ? moneyClosedKeptSentence(tight.scope, tight.usedUsd, tight.limit.value, tight.closedHeld)
            : moneyKeptSentence(tight.scope, tight.usedUsd, tight.limit.value, { own: true, next: 'card' })
          : moneyNearSentence(tight.scope, tight.usedUsd, tight.limit.value),
    };
  // A limit that is FINAL (not even one reserve fits) is named before one that only other ferrets' reserves fill and that passes by
  // itself: otherwise the answer says "passes" for hours while the run's own limit is the real one.
  const oneReserve = (bound: MoneyBound): number =>
    Math.min(input.reserveUsd ?? MONEY_RESERVE_USD, bound.limit.value / 10);
  const nears = bounds.filter(bound => bound.usedUsd + bound.reservedUsd >= bound.limit.value);
  // Reserves of ferrets that LEFT never go before the day turns: they count with the seat that is asked for, so the answer is final, not "passes".
  const finalNear = (bound: MoneyBound): boolean =>
    bound.usedUsd + oneReserve(bound) * (1 + bound.closedHeld) >= bound.limit.value;
  const near = nears.find(finalNear) ?? nears[0];
  return near === undefined
    ? {
        kind: 'allow',
        unknownForMs: 0,
        // New-run capacity includes today's older generations. Consent still names the total approved amount.
        leftUsd: Math.max(
          0,
          Math.round(Math.min(...bounds.map(bound => bound.limit.value - bound.usedUsd)) * MICROS) / MICROS,
        ),
      }
    : {
        kind: 'refuse',
        bound: near,
        ...(tightBound !== undefined && tight === undefined ? { tightWaits: true as const } : {}),
        unknownForMs: 0,
        refusal: {
          ...(near.scope.endsWith('-day')
            ? { kind: 'later' as const, scope: near.scope, laterAtMs: day.endMs }
            : { kind: 'needs-yes' as const, scope: near.scope }),
          // The door says it itself: when ONE reserve still fits under the limit, only the reserves of live ferrets fill it and it passes.
          ...(!finalNear(near) ? { passes: true as const } : {}),
        },
        sentence:
          near.usedUsd + oneReserve(near) < near.limit.value && near.closedHeld > 0 && finalNear(near)
            ? moneyClosedKeptSentence(near.scope, near.usedUsd, near.limit.value, near.closedHeld)
            : near.usedUsd + oneReserve(near) < near.limit.value
              ? // One reserve still fits: only ferrets that have already started fill the limit, and the start goes on by itself.
                moneyKeptSentence(near.scope, near.usedUsd, near.limit.value, {
                  own: tightBound !== undefined && tight === undefined,
                  next: 'lead',
                })
              : moneyNearSentence(near.scope, near.usedUsd, near.limit.value),
      };
}

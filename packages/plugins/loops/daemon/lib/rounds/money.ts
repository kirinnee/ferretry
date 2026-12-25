/** Money admission is a pure read of membership and Usage's figures. It never maintains a running total. */
import type { EffectiveLimits, Limit } from '../../../contract/effective.ts';
import type { MoneyUnknownBecause } from '../../../contract/money.ts';
import type { LoopMoneyRefusal } from '@ferretry/core-ferrets/contract';
import {
  MONEY_RESERVE_USD,
  moneyClosedKeptSentence,
  moneyFinalByHandWords,
  moneyKeptSentence,
  moneyLimitSentence,
  moneyNearSentence,
  moneyAgentsUnreadSentence,
  moneyAgentsUnreadStopSentence,
  moneyInnerAgentsSentence,
  moneyInnerAgentsStopSentence,
  type MoneyNext,
  moneyNextWords,
  moneyPriceListSentence,
  moneyPriceListStopSentence,
  moneySettledHoldSentence,
  moneySettledStopSentence,
  moneySettingsStopSentence,
  moneySettingsWaitSentence,
  reservesFit,
} from '../../../contract/money-words.ts';
import {
  ferretWho,
  cannotEndNextWords,
  cannotEndWords,
  recordUnreadWords,
  spendNeverReadWords,
  spendNotReadWords,
  spendStopWords,
  takeOutWords,
} from '../../../contract/ferret-words.ts';

/** The id of the stand-in session that says the settings of the limits cannot be read (its `unknown` is the file's name). */
export const SETTINGS_UNAVAILABLE = 'settings-unavailable';
export const MONEY_UNKNOWN_GRACE_MS = 5 * 60_000;
const MICROS = 1_000_000;
/** The stand-in session for "Usage or the task itself could not be read": it is no ferret, so no sentence names it. */
export const USAGE_UNAVAILABLE = 'usage-unavailable';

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
  /** `unknown` only because Usage has not answered with a figure yet (never read from the note's words): it passes, and is said in one plain sentence. */
  readonly notReadYet?: true;
  /** `unknown` for a reason a PERSON can settle, by its name: said before anything that only needs time. */
  readonly because?: Exclude<MoneyUnknownBecause, 'left-unread' | 'cannot-end'>;
  /**
   * The figure of a RUNNING ferret is old (its read is older than 75 seconds, or has no time): `usdMicros` stays as a floor that still
   * counts and may stop the run, but what it spends now is unknown.
   */
  readonly stale?: true;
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
  /** How many reserves that is: one for each ferret that holds one, and one for the seat that is asked for. */
  readonly reserves: number;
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
      /** What a start by hand is told after `sentence`. Apart from it, because `sentence` is stored as the words of the STOP (nobody asked there). */
      readonly byHand?: string;
      readonly observeUnknown?: true;
      /** The named reason it is unknown. `left-unread`: a ferret of this task left without a figure; nobody reads it again, so it holds until the day turns. */
      readonly because?: MoneyUnknownBecause;
      /** The ids of the ferrets `because` speaks of: a stop keeps them, so its words are shown only while they are still true. */
      readonly ferrets?: readonly string[];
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
  /** Who reads the answer, for what it says comes next (see `MoneyNext`). Left out, it promises nothing. */
  readonly next?: MoneyNext;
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

const sameRun = (a: Pick<MoneyRun, 'task' | 'generation'>, b: Pick<MoneyRun, 'task' | 'generation'>): boolean =>
  a.task === b.task && a.generation === b.generation;

/** Whole cost on every local day the session overlaps: a midnight crossing never undercounts. */
const moneyOnDay = (session: MoneySession, day: NonNullable<MoneyInput['day']>): boolean =>
  // A start later than today can only come from a clock that was set back: it counts today (a ferret that "started tomorrow" is not free).
  session.endedAt === null || session.endedAt >= day.startMs;

const UNTIL_KNOWN = 'No new ferret may start until spend is known.';
const DAY_UNREAD = 'Usage’s day and spend could not be read.';
/** What a person can settle, in the order it is said. */
const TO_SETTLE = [
  'price',
  'price-list',
  'inner-agents',
  'agents-unread',
  'record-unread',
  'earlier-conversation',
] as const;

/** Of these: what never gets a figure while that ferret is in the run, so taking it out is what helps. */
const NAMED_FERRET: readonly MoneyUnknownBecause[] = ['inner-agents', 'agents-unread', 'record-unread'];

/** The ferrets that keep the spend from being known, as ONE reason: who, the words while it waits, and the words of the stop. */
interface Unread {
  readonly because?: MoneyUnknownBecause;
  readonly ids?: readonly string[];
  readonly who: readonly string[];
  readonly waits: string;
  readonly stops: string;
  /** Said with figures that are only OLD: one slow look on a busy computer is no reason to stop work. */
  readonly old: boolean;
}
/**
 * One order for all: a ferret that left holds the longest; then what a person can settle, by its name; then any other reason; and last what
 * only needs time. So a price that is missing never hides behind "not read yet".
 */
const unreadOf = (flagged: readonly MoneySession[], task: string): Unread => {
  const whos = (of: readonly MoneySession[]): readonly string[] => [
    ...new Set(of.map(session => ferretWho(session.name, session.id))),
  ];
  const left = flagged.filter(session => session.closed === true);
  if (left.length > 0) {
    const words = spendNeverReadWords(whos(left));
    return { because: 'left-unread', who: whos(left), waits: words, stops: words, old: false };
  }
  const inOwnWords = (session: MoneySession): string =>
    session.id === USAGE_UNAVAILABLE
      ? (session.unknown ?? '')
      : `${ferretWho(session.name, session.id)}: ${session.unknown ?? ''}`;
  const plain = (because: 'price' | undefined, session: MoneySession): Unread => ({
    ...(because === undefined ? {} : { because }),
    who: whos([session]),
    waits: `${UNTIL_KNOWN} ${inOwnWords(session)}`,
    stops: `Stopped because spend could not be read for five minutes. ${inOwnWords(session)}`,
    old: false,
  });
  for (const because of TO_SETTLE) {
    // A settled floor is final only for the run it belongs to; one of another task closes by itself when that run stops, so it passes.
    const those = flagged.filter(
      session =>
        session.because === because &&
        session.unknown !== undefined &&
        (because !== 'earlier-conversation' || session.task === task),
    );
    const first = those[0];
    if (first === undefined) continue;
    const who = whos(those);
    const old = those.every(session => session.stale === true);
    if (because === 'price') return plain(because, first);
    if (because === 'record-unread')
      return {
        because,
        ids: those.map(each => each.id),
        who,
        waits: `${UNTIL_KNOWN} ${recordUnreadWords(who)}`,
        stops: `Stopped. ${cannotEndWords([...new Map(those.map(session => [session.id, session])).values()])}`,
        old: false,
      };
    if (because === 'agents-unread')
      return {
        because,
        ids: those.map(each => each.id),
        who,
        waits: `${UNTIL_KNOWN} ${moneyAgentsUnreadSentence(who)}`,
        stops: moneyAgentsUnreadStopSentence(who),
        old: false,
      };
    if (because === 'earlier-conversation')
      return {
        because,
        ids: those.map(each => each.id),
        who,
        waits: moneySettledHoldSentence(who),
        stops: moneySettledStopSentence(who),
        old: false,
      };
    if (because === 'inner-agents')
      return {
        because,
        ids: those.map(each => each.id),
        who,
        waits: moneyInnerAgentsSentence(who),
        stops: moneyInnerAgentsStopSentence(who),
        old: false,
      };
    return {
      because,
      who,
      waits: `${UNTIL_KNOWN} ${moneyPriceListSentence(who)}`,
      stops: moneyPriceListStopSentence(who),
      old,
    };
  }
  const needsTime = (session: MoneySession): boolean =>
    session.notReadYet === true ||
    session.stale === true ||
    session.unknown === undefined ||
    (session.because === 'earlier-conversation' && session.task !== task);
  const other = flagged.find(session => !needsTime(session));
  if (other !== undefined) return plain(undefined, other);
  const who = whos(flagged);
  return {
    who,
    waits: `${UNTIL_KNOWN} ${spendNotReadWords(who)}`,
    stops: spendStopWords(who),
    old: flagged.every(session => session.stale === true),
  };
};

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
  // A project has no day limit of its own unless somebody set one (the owner, 24 Dec 2026: the money belongs to the loop). Without one the
  // value is only the computer's again, and the computer's own limit speaks for itself.
  const ofProject = (limit: Limit): boolean => limit.setBy === 'project';
  if (day !== undefined && ofProject(limits.projectUsdPerDay))
    scopes.unshift([
      'project-day',
      limits.projectUsdPerDay,
      session => session.project === run.project && moneyOnDay(session, day),
    ]);
  if (day !== undefined) scopes.unshift(['machine-day', limits.machineUsdPerDay, session => moneyOnDay(session, day)]);
  if (day !== undefined)
    scopes.push(['task-day', limits.loopUsdPerDay, session => session.task === run.task && moneyOnDay(session, day)]);
  /** Every member that keeps the spend from being known, in the order met. */
  const flagged: MoneySession[] = [];
  const flag = (session: MoneySession): void => {
    if (!flagged.includes(session)) flagged.push(session);
  };
  let observed = day === undefined;
  const oneReserve = (limit: Limit): number => Math.min(input.reserveUsd ?? MONEY_RESERVE_USD, limit.value / 10);
  const fits = (bound: MoneyBound, count: number): boolean =>
    reservesFit(bound.usedUsd, bound.limit.value, count, oneReserve(bound.limit));
  const bounds: MoneyBound[] = scopes.map(([scope, limit, concerns]) => {
    const members = sessions.filter(concerns);
    for (const session of members) {
      if (session.unknown === undefined && session.usdMicros !== undefined) continue;
      if (session.closed) {
        if (session.usdMicros === undefined && session.task === run.task && input.start && session.detached !== 1)
          flag(session);
        continue;
      }
      if (session.task === run.task) {
        observed = true;
        flag(session);
      } else if (input.start) flag(session);
    }
    const reserves = members.filter(holdsReserve).length + (input.start ? 1 : 0);
    return {
      scope: limit.setBy === 'spec' ? 'run' : scope,
      limit,
      usedUsd: members.reduce((sum, session) => sum + (session.usdMicros ?? 0), 0) / MICROS,
      reserves,
      reservedUsd: oneReserve(limit) * reserves,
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
      ...(moneyFinalByHandWords(input.next, spent.scope) === ''
        ? {}
        : { byHand: moneyFinalByHandWords(input.next, spent.scope) }),
    };
  if (day === undefined || flagged.length > 0) {
    const graceOver = observed && input.unknownForMs >= MONEY_UNKNOWN_GRACE_MS;
    // A stop is this run's own: only its own living ferrets are its reason, never one of another run that a start happened to meet.
    const own = flagged.filter(session => session.task === run.task && session.closed !== true);
    // The settings of the limits that cannot be read are no ferret's: always first, before anything is asked of the ferrets.
    const settings = flagged.find(session => session.because === 'settings');
    const unread: Unread =
      settings !== undefined
        ? {
            because: 'settings',
            who: [],
            waits: moneySettingsWaitSentence(settings.unknown ?? ''),
            stops: moneySettingsStopSentence(settings.unknown ?? ''),
            old: false,
          }
        : day === undefined
          ? {
              who: [],
              waits: `${UNTIL_KNOWN} ${DAY_UNREAD}`,
              stops: `Stopped because spend could not be read for five minutes. ${DAY_UNREAD}`,
              old: false,
            }
          : unreadOf(graceOver ? own : flagged, run.task);
    // The stop for figures that are only old needs two looks in a row. A figure over its limit never gets here: it stopped above, old or not.
    const stopNow = graceOver && (!unread.old || (input.staleLooks ?? 0) >= 2);
    const { because } = unread;
    // The card asks for the NEXT generation: a ferret of the run on the card can be taken out there, one of an older run cannot.
    const takeOut =
      input.next === 'card' &&
      flagged.every(
        session =>
          (session.closed !== true && !NAMED_FERRET.some(each => each === session.because)) ||
          (session.task === run.task && session.generation === run.generation - 1),
      );
    const nextWords = (): string => {
      if (input.next === undefined || because === 'settings') return '';
      if (because === 'left-unread') return takeOut ? takeOutWords(unread.who) : moneyNextWords(input.next, 'midnight');
      if (NAMED_FERRET.some(each => each === because) && takeOut) return cannotEndNextWords(unread.who.length);
      // A settled floor: nothing is promised here; the card says when Go on is possible.
      if (because === 'earlier-conversation') return '';
      // Agents of its own never become known by themselves: to the lead nothing is promised.
      return because === 'inner-agents' && input.next === 'lead' ? '' : moneyNextWords(input.next, 'soon');
    };
    return {
      kind: stopNow ? 'stop' : 'refuse',
      unknown: true,
      ...(observed ? { observeUnknown: true as const } : {}),
      ...(because === undefined ? {} : { because }),
      ...(unread.ids === undefined ? {} : { ferrets: unread.ids }),
      // Unread spend passes by itself while it is only waited for; after five minutes it is a stop and final. What left never passes before the day turns.
      refusal:
        stopNow || because === 'left-unread' || because === 'earlier-conversation'
          ? { kind: 'unknown' }
          : { kind: 'unknown', passes: true },
      unknownForMs: input.unknownForMs,
      sentence: stopNow ? unread.stops : [unread.waits, nextWords()].filter(words => words !== '').join(' '),
    };
  }
  if (!input.start) return { kind: 'allow', unknownForMs: 0 };
  if (day === undefined) throw new Error('An unknown day must have refused before counting runs.');
  const dayRuns = [
    ...new Map(input.runs.map(each => [`${each.task}:${String(each.generation)}`, each])).values(),
  ].filter(each => each.startedAt >= day.startMs);
  const counts: readonly (readonly [number, Limit, string])[] = [
    [dayRuns.filter(each => each.task === run.task).length, limits.loopRunsPerDay, 'this task'],
    ...(ofProject(limits.projectRunsPerDay)
      ? [
          [
            dayRuns.filter(each => each.project === run.project).length,
            limits.projectRunsPerDay,
            'this project',
          ] as const,
        ]
      : []),
    [dayRuns.length, limits.machineRunsPerDay, 'this computer'],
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
          bound => bound.usedUsd < bound.limit.value && !fits(bound, 1 + bound.ownHeld + bound.otherClosedHeld),
        )
      : undefined;
  const tight = working && input.liveWaitedOut !== true ? undefined : tightBound;

  // Reserves of ferrets that LEFT never go before the day turns: they count with the seat that is asked for, so the answer is final, not "passes".
  const finalNear = (bound: MoneyBound): boolean => !fits(bound, 1 + bound.closedHeld);
  if (tight !== undefined)
    return {
      kind: 'stop',
      bound: tight,
      unknownForMs: 0,
      onlyThisRun: true,
      refusal: tight.scope.endsWith('-day')
        ? { kind: 'later', scope: tight.scope, laterAtMs: day.endMs }
        : { kind: 'needs-yes', scope: tight.scope },
      sentence: fits(tight, 1)
        ? // Those that left are named only when they ALONE make it final; beside living ones it is this task's own ferrets that fill it.
          tight.closedHeld > 0 && finalNear(tight)
          ? moneyClosedKeptSentence(tight.scope, tight.usedUsd, tight.limit.value, tight.closedHeld)
          : moneyKeptSentence(tight.scope, tight.usedUsd, tight.limit.value, { own: true, next: 'card' })
        : moneyNearSentence(tight.scope, tight.usedUsd, tight.limit.value),
    };
  // A limit that is FINAL (not even one reserve fits) is named before one that only other ferrets' reserves fill and that passes by
  // itself: otherwise the answer says "passes" for hours while the run's own limit is the real one.
  const nears = bounds.filter(bound => !fits(bound, bound.reserves));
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
          fits(near, 1) && near.closedHeld > 0 && finalNear(near)
            ? `${moneyClosedKeptSentence(near.scope, near.usedUsd, near.limit.value, near.closedHeld)}${moneyFinalByHandWords(input.next, near.scope)}`
            : fits(near, 1)
              ? // One reserve still fits: only ferrets that have already started fill the limit. What comes next depends on who asked.
                moneyKeptSentence(near.scope, near.usedUsd, near.limit.value, {
                  own: tightBound !== undefined && tight === undefined,
                  ...(input.next === undefined ? {} : { next: input.next }),
                })
              : `${moneyNearSentence(near.scope, near.usedUsd, near.limit.value)}${moneyFinalByHandWords(input.next, near.scope)}`,
      };
}

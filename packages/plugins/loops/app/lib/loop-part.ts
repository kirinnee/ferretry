/**
 * THE WORDS AND NUMBERS OF THE LOOP PART. Pure: a `LoopRead` and the clock become the rows the part draws. A fact nobody knows is
 * said ("not known"), never shown as 0; a figure Usage has read only in part, and a total with an unknown part, say "at least".
 * A total is the sum of the rows as they are shown (minutes and cents rounded per row), so a person can add the column up.
 */
import type { LoopRead, LoopRoundRead, LoopSeatKind, LoopSeatRead } from '../../contract/index.ts';

export const NOT_KNOWN = 'not known';
/** A seat that has not started (it stands in the start line) has used nothing: that is not "not known" and not 0. */
const NOT_YET = '—';
const MINUTE_MS = 60_000;

const ORDER: readonly LoopSeatKind[] = ['builder', 'reviewer', 'dampener', 'checkpointer', 'redesign'];

const ROLE_WORDS: Readonly<Record<LoopSeatKind, string>> = {
  builder: 'Builder',
  reviewer: 'Reviewer',
  dampener: 'Dampener',
  checkpointer: 'Checkpointer',
  redesign: 'Redesign check',
};
const ROLE_ONE: Readonly<Record<LoopSeatKind, string>> = {
  builder: 'the builder',
  reviewer: 'a reviewer',
  dampener: 'the dampener',
  checkpointer: 'the checkpointer',
  redesign: 'the redesign check',
};
const ROLE_MANY: Readonly<Record<LoopSeatKind, string>> = {
  builder: 'builders',
  reviewer: 'reviewers',
  dampener: 'dampeners',
  checkpointer: 'checkpointers',
  redesign: 'redesign checks',
};
const ROLE_LOWER: Readonly<Record<LoopSeatKind, string>> = {
  builder: 'builder',
  reviewer: 'reviewer',
  dampener: 'dampener',
  checkpointer: 'checkpointer',
  redesign: 'redesign check',
};
const ROUND_WORDS = {
  building: 'the builder is at work',
  reviewing: 'under review',
  judging: 'being judged',
  designing: 'the approach is being weighed',
  closed: 'closed',
} as const;
const RUN_WORDS = { passed: 'passed', completed: 'done', tripped: 'stopped', stopped: 'stopped' } as const;

/** 12 345 → "12.3k", 70 000 → "70k", 1 200 000 → "1.2M", 900 → "900". */
const short = (n: number): string => {
  const trim = (value: number): string => value.toFixed(1).replace(/\.0$/u, '');
  if (n < 1000) return String(n);
  return n < 1_000_000 ? `${trim(n / 1000)}k` : `${trim(n / 1_000_000)}M`;
};

type Tokens = NonNullable<LoopSeatRead['tokens']>;
type Context = NonNullable<LoopSeatRead['context']>;

export const tokensText = (tokens: Tokens | null): string =>
  tokens === null ? NOT_KNOWN : `${short(tokens.input)} in · ${short(tokens.output)} out`;

/** What a row shows and a total adds: whole cents. */
const centsOf = (micros: number): number => Math.round(micros / 10_000);
const centsText = (cents: number, anyUse: boolean): string =>
  cents === 0 && anyUse ? 'under $0.01' : `$${(cents / 100).toFixed(2)}`;

export const moneyText = (micros: number | null): string =>
  micros === null ? NOT_KNOWN : centsText(centsOf(micros), micros > 0);

export const contextText = (context: Context | null): string => {
  if (context === null) return NOT_KNOWN;
  if (context.window === null || context.window === 0) return short(context.tokens);
  return `${short(context.tokens)} of ${short(context.window)} (${String(Math.round((context.tokens / context.window) * 100))}%)`;
};

const waits = (seat: LoopSeatRead): boolean => seat.waiting !== null && seat.to === null;

/** Minutes a seat has used: a seat in the start line has used none, and one still running counts up to now. */
const usedMs = (seat: LoopSeatRead, now: number): number =>
  waits(seat) ? 0 : Math.max(0, (seat.to ?? now) - seat.from);
const minutesWhole = (seat: LoopSeatRead, now: number): number => Math.round(usedMs(seat, now) / MINUTE_MS);

const minutesLabel = (minutes: number, anyUse: boolean): string =>
  minutes === 0 && anyUse ? 'under 1 min' : `${String(minutes)} min`;

export const minutesText = (seat: LoopSeatRead, now: number): string => {
  if (waits(seat)) return 'waiting';
  return minutesLabel(minutesWhole(seat, now), usedMs(seat, now) > 0);
};

type LoopPartStatus = 'works' | 'waits' | 'done';
const statusOf = (seat: LoopSeatRead): LoopPartStatus => (seat.to !== null ? 'done' : waits(seat) ? 'waits' : 'works');

interface LoopPartRow {
  readonly key: string;
  /** `works` (its ferret runs), `waits` (in the start line) or `done`: the first thing a row says. */
  readonly status: LoopPartStatus;
  /** `Reviewer 2 · area 1`: reviewers are numbered inside their round, so two of one area read apart. */
  readonly role: string;
  /** `Reviewer 2`: the short name beside its bar, where the area has no room. */
  readonly name: string;
  readonly ferret: string;
  readonly model: string;
  readonly minutes: string;
  readonly tokens: string;
  readonly money: string;
  readonly context: string;
  /** What it waits for, when it stands in the start line. */
  readonly waiting: string | null;
  /** Where its bar starts and how wide it is, in percent of the whole time line. */
  readonly left: number;
  readonly width: number;
}

interface LoopPartGroup {
  readonly n: number;
  readonly title: string;
  readonly state: string;
  /** The newest round is open; older ones are closed until a person opens them. */
  readonly open: boolean;
  readonly rows: readonly LoopPartRow[];
  readonly decided: readonly string[];
}

interface LoopPartTotals {
  readonly time: string;
  readonly tokens: string;
  readonly money: string;
  readonly context: string;
  /** Why a figure above says "at least", in a sentence; `null` when every part is known. */
  readonly why: string | null;
}

export interface LoopPartModel {
  /** The most important thing first: which round, and who works or waits in it. */
  readonly headline: string;
  readonly totals: LoopPartTotals;
  /** Newest round first. */
  readonly groups: readonly LoopPartGroup[];
  readonly notes: readonly string[];
}

const atLeast = (whole: boolean, text: string): string => (whole ? text : `at least ${text}`);

const listed = (words: readonly string[]): string =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;

/** `one reviewer`, `2 builders and one dampener`: seats of one kind counted, in the order a person reads a round. */
const namesOf = (seats: readonly LoopSeatRead[]): string =>
  listed(
    ORDER.flatMap(role => {
      const n = seats.filter(seat => seat.role === role).length;
      return n === 0 ? [] : [n === 1 ? `one ${ROLE_LOWER[role]}` : `${String(n)} ${ROLE_MANY[role]}`];
    }),
  );

/** "Round 3 of 6: a reviewer works, 1 waits for a free place": who is at work and who stands in the start line right now. */
const headlineOf = (read: LoopRead, newest: LoopRoundRead | undefined): string => {
  if (newest === undefined || read.run === null) return '';
  const lead = `Round ${String(newest.n)} of ${String(Math.max(read.run.of, newest.n))}`;
  if (read.run.state !== 'active') return `${lead}: ${RUN_WORDS[read.run.state]}`;
  const live = newest.seats.filter(seat => seat.to === null);
  const working = live.filter(seat => !waits(seat));
  const waiting = live.filter(waits);
  const parts: string[] = [];
  if (working.length > 0)
    parts.push(
      `${listed(
        ORDER.flatMap(role => {
          const n = working.filter(seat => seat.role === role).length;
          return n === 0 ? [] : [n === 1 ? ROLE_ONE[role] : `${String(n)} ${ROLE_MANY[role]}`];
        }),
      )} ${working.length === 1 ? 'works' : 'work'}`,
    );
  if (waiting.length > 0) {
    const what = [...new Set(waiting.flatMap(seat => (seat.waiting === null ? [] : [seat.waiting])))];
    parts.push(`${String(waiting.length)} ${waiting.length === 1 ? 'waits' : 'wait'} for ${listed(what)}`);
  }
  return `${lead}: ${parts.length === 0 ? ROUND_WORDS[newest.state] : parts.join(', ')}`;
};

export const loopPartModel = (read: LoopRead, now: number): LoopPartModel => {
  const seats = read.rounds.flatMap(round => round.seats);
  const start = seats.length === 0 ? now : Math.min(...seats.map(seat => seat.from));
  const end = seats.length === 0 ? now : Math.max(...seats.map(seat => seat.to ?? now));
  const span = Math.max(1, end - start);
  const newestFirst = [...read.rounds].sort((a, b) => b.n - a.n);
  const groups = newestFirst.map((round, place): LoopPartGroup => {
    let reviewers = 0;
    return {
      n: round.n,
      title: `Round ${String(round.n)}`,
      state: round.state,
      open: place === 0,
      decided: round.decided,
      rows: round.seats.map((seat, index): LoopPartRow => {
        const left = ((seat.from - start) / span) * 100;
        const width = (usedMs(seat, now) / span) * 100;
        const named = ROLE_WORDS[seat.role];
        if (seat.role === 'reviewer') reviewers += 1;
        const who = seat.role === 'reviewer' ? `${named} ${String(reviewers)}` : named;
        const idle = waits(seat);
        // A floor is never shown as the whole: a ferret Usage has read only in part says "at least".
        const part = (text: string): string => (idle ? NOT_YET : seat.partial ? `at least ${text}` : text);
        return {
          key: `${String(round.n)}:${seat.ferret}:${String(index)}`,
          status: statusOf(seat),
          role: seat.area === null ? who : `${who} · ${seat.area}`,
          name: who,
          ferret: seat.ferret,
          model: seat.model ?? NOT_KNOWN,
          minutes: minutesText(seat, now),
          tokens: part(tokensText(seat.tokens)),
          money: part(moneyText(seat.usdMicros)),
          context: part(contextText(seat.context)),
          waiting: seat.to === null ? seat.waiting : null,
          left: Math.round(left * 100) / 100,
          width: Math.round(Math.max(width, 1) * 100) / 100,
        };
      }),
    };
  });
  // A seat in the start line has used nothing, so it is neither unknown nor part of any sum.
  const counted = seats.filter(seat => !waits(seat));
  const knownTokens = counted.flatMap(seat => (seat.tokens === null ? [] : [seat.tokens]));
  const knownMoney = counted.flatMap(seat => (seat.usdMicros === null ? [] : [seat.usdMicros]));
  const knownContext = counted.flatMap(seat => (seat.context === null ? [] : [seat.context]));
  const fullest = knownContext.reduce<Context | null>(
    (most, each) => (most === null || each.tokens > most.tokens ? each : most),
    null,
  );
  const noPart = counted.every(seat => !seat.partial);
  const whole = (parts: readonly unknown[]): boolean => noPart && parts.length === counted.length;
  const minutes = counted.reduce((sum, seat) => sum + minutesWhole(seat, now), 0);
  const unknown = counted.filter(
    seat => !seat.partial && (seat.tokens === null || seat.usdMicros === null || seat.context === null),
  );
  const partial = counted.filter(seat => seat.partial);
  const reasons = [
    ...(unknown.length === 0
      ? []
      : [`the usage of ${namesOf(unknown)} ${unknown.length === 1 ? 'is' : 'are'} not known`]),
    ...(partial.length === 0
      ? []
      : [`the usage of ${namesOf(partial)} ${partial.length === 1 ? 'was' : 'were'} read only in part`]),
  ];
  const totals: LoopPartTotals = {
    time: minutesLabel(
      minutes,
      counted.some(seat => usedMs(seat, now) > 0),
    ),
    tokens:
      knownTokens.length === 0
        ? NOT_KNOWN
        : atLeast(
            whole(knownTokens),
            tokensText({
              input: knownTokens.reduce((sum, each) => sum + each.input, 0),
              cached: knownTokens.reduce((sum, each) => sum + each.cached, 0),
              output: knownTokens.reduce((sum, each) => sum + each.output, 0),
            }),
          ),
    money:
      knownMoney.length === 0
        ? NOT_KNOWN
        : atLeast(
            whole(knownMoney),
            centsText(
              knownMoney.reduce((sum, each) => sum + centsOf(each), 0),
              knownMoney.some(each => each > 0),
            ),
          ),
    context: fullest === null ? NOT_KNOWN : atLeast(whole(knownContext), contextText(fullest)),
    why: reasons.length === 0 ? null : `The real figures may be higher: ${reasons.join(' and ')}.`,
  };
  return { headline: headlineOf(read, newestFirst[0]), totals, groups, notes: read.notes };
};

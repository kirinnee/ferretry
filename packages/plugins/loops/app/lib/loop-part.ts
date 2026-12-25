/**
 * THE WORDS AND NUMBERS OF THE LOOP PART. Pure: a `LoopRead` and the clock become the rows the part draws. A fact nobody knows is
 * said ("not known"), never shown as 0, and a total that has an unknown part says "at least".
 */
import type { LoopRead, LoopSeatKind, LoopSeatRead } from '../../contract/index.ts';

export const NOT_KNOWN = 'not known';
const MINUTE_MS = 60_000;

const ROLE_WORDS: Readonly<Record<LoopSeatKind, string>> = {
  builder: 'Builder',
  reviewer: 'Reviewer',
  dampener: 'Dampener',
  checkpointer: 'Checkpointer',
  redesign: 'Redesign check',
};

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

export const moneyText = (micros: number | null): string => {
  if (micros === null) return NOT_KNOWN;
  return micros > 0 && micros < 10_000 ? 'under $0.01' : `$${(micros / 1_000_000).toFixed(2)}`;
};

export const contextText = (context: Context | null): string => {
  if (context === null) return NOT_KNOWN;
  if (context.window === null || context.window === 0) return short(context.tokens);
  return `${short(context.tokens)} of ${short(context.window)} (${String(Math.round((context.tokens / context.window) * 100))}%)`;
};

/** Minutes a seat has used: a seat in the start line has used none, and one still running counts up to now. */
const usedMs = (seat: LoopSeatRead, now: number): number =>
  seat.waiting !== null && seat.to === null ? 0 : Math.max(0, (seat.to ?? now) - seat.from);

const minutesOf = (ms: number): string => (ms < MINUTE_MS ? 'under 1 min' : `${String(Math.round(ms / MINUTE_MS))} min`);

export const minutesText = (seat: LoopSeatRead, now: number): string => {
  if (seat.waiting !== null && seat.to === null) return 'waiting';
  const text = minutesOf(usedMs(seat, now));
  return seat.to === null ? `${text} so far` : text;
};

export interface LoopPartRow {
  readonly key: string;
  readonly role: string;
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

export interface LoopPartGroup {
  readonly n: number;
  readonly title: string;
  readonly state: string;
  readonly rows: readonly LoopPartRow[];
  readonly decided: readonly string[];
}

export interface LoopPartModel {
  readonly groups: readonly LoopPartGroup[];
  readonly totals: { readonly minutes: string; readonly tokens: string; readonly money: string; readonly context: string };
  readonly notes: readonly string[];
}

const atLeast = (known: boolean, text: string): string => (known ? text : `at least ${text}`);

export const loopPartModel = (read: LoopRead, now: number): LoopPartModel => {
  const seats = read.rounds.flatMap(round => round.seats);
  const start = Math.min(...seats.map(seat => seat.from));
  const end = Math.max(...seats.map(seat => seat.to ?? now));
  const span = Math.max(1, end - start);
  const groups = read.rounds.map(round => ({
    n: round.n,
    title: `Round ${String(round.n)}`,
    state: round.state,
    decided: round.decided,
    rows: round.seats.map((seat, index): LoopPartRow => {
      const left = ((seat.from - start) / span) * 100;
      const width = (usedMs(seat, now) / span) * 100;
      return {
        key: `${String(round.n)}:${seat.ferret}:${String(index)}`,
        role: seat.area === null ? ROLE_WORDS[seat.role] : `${ROLE_WORDS[seat.role]} · ${seat.area}`,
        ferret: seat.ferret,
        model: seat.model ?? NOT_KNOWN,
        minutes: minutesText(seat, now),
        tokens: tokensText(seat.tokens),
        money: moneyText(seat.usdMicros),
        context: contextText(seat.context),
        waiting: seat.to === null ? seat.waiting : null,
        left: Math.round(left * 100) / 100,
        width: Math.round(Math.max(width, 1) * 100) / 100,
      };
    }),
  }));
  const knownTokens = seats.flatMap(seat => (seat.tokens === null ? [] : [seat.tokens]));
  const knownMoney = seats.flatMap(seat => (seat.usdMicros === null ? [] : [seat.usdMicros]));
  const knownContext = seats.flatMap(seat => (seat.context === null ? [] : [seat.context]));
  const fullest = knownContext.reduce<Context | null>(
    (most, each) => (most === null || each.tokens > most.tokens ? each : most),
    null,
  );
  const whole = (parts: readonly unknown[]): boolean => parts.length === seats.length;
  const totals = {
    minutes: minutesOf(seats.reduce((sum, seat) => sum + usedMs(seat, now), 0)),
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
        : atLeast(whole(knownMoney), moneyText(knownMoney.reduce((sum, each) => sum + each, 0))),
    context: fullest === null ? NOT_KNOWN : atLeast(whole(knownContext), contextText(fullest)),
  };
  return { groups, totals, notes: read.notes };
};

/**
 * ONE NUMBER ON EVERY PAGE. A login's number comes from several places (the clock's read, Check now, a working ferret's status line, which
 * writes its file without a word to the daemon), and each page reads at its own moment. So the word goes out where the numbers are handed
 * out: the first reader given a number nobody was told of makes the daemon say `logins.changed`, and every open page reads again at that word.
 *
 * - Judged as a person sees it: the whole percent of each window, and when it refills. A newer time alone, or a refill time that wanders by
 *   seconds from one answer to the next, is no news.
 * - Only forward: a list begun before a newer number was told says nothing, so two numbers never call each other back.
 * - The first list after a start is taken as told: the pages read anew when the daemon comes back.
 */
import type { LoginView } from '../../../contract/index.ts';

/** How far a refill time may wander and still be the same window. */
const SAME_REFILL_MS = 5 * 60_000;

interface ToldWindow {
  readonly name: string;
  readonly percent?: number;
  readonly refillsAt?: number;
}

interface ToldNumber {
  readonly at?: number;
  readonly windows: readonly ToldWindow[];
}

const instant = (value: string | undefined): number | undefined =>
  value === undefined ? undefined : Date.parse(value);

function windowOf(name: string, window: { readonly usedPercent?: number; readonly resetsAt?: string }): ToldWindow {
  const refillsAt = instant(window.resetsAt);
  return {
    name,
    ...(window.usedPercent === undefined ? {} : { percent: Math.round(window.usedPercent) }),
    ...(refillsAt === undefined ? {} : { refillsAt }),
  };
}

function numberOf({ usage }: LoginView): ToldNumber {
  const at = instant(usage.provider?.at ?? usage.at);
  return {
    ...(at === undefined ? {} : { at }),
    windows: [
      windowOf('five hours', usage.fiveHour),
      windowOf('week', usage.weekly),
      ...(usage.provider?.windows ?? []).map(window => windowOf(`provider: ${window.label}`, window)),
    ],
  };
}

const sameRefill = (a: number | undefined, b: number | undefined): boolean =>
  a === undefined || b === undefined ? a === b : Math.abs(a - b) <= SAME_REFILL_MS;

const sameWindows = (a: readonly ToldWindow[], b: readonly ToldWindow[]): boolean =>
  a.length === b.length &&
  a.every((window, index) => {
    const other = b[index] as ToldWindow;
    return (
      window.name === other.name && window.percent === other.percent && sameRefill(window.refillsAt, other.refillsAt)
    );
  });

export class NumbersTold {
  #told: Map<string, ToldNumber> | undefined;

  /** The logins whose number on this list nobody was told of yet; they count as told from here on. */
  newIn(logins: readonly LoginView[]): readonly string[] {
    const before = this.#told;
    const next = new Map<string, ToldNumber>();
    const news: string[] = [];
    for (const login of logins) {
      const number = numberOf(login);
      const told = before?.get(login.id);
      const older = told?.at !== undefined && number.at !== undefined && number.at < told.at;
      next.set(login.id, older ? told : number);
      if (told !== undefined && !older && !sameWindows(told.windows, number.windows)) news.push(login.id);
    }
    this.#told = next;
    return news;
  }
}

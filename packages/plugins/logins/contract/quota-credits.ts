/**
 * QUOTA IN CREDITS (owner, Dec 28: "we use 5% of a 10x, then we use 0.5 worth of usage ... show how much we have total, that would be 80
 * credit, and the status should show how many credit left, and how much will add back (each refresh add back 10). show in both credit
 * and % of total credit"). A pure function of `GET /v1/logins`: it reads nothing, stores nothing, asks nobody.
 *
 * The rules:
 *   - A credit is ONE WEEK of a 20-dollar plan, the same unit at both makers (`CREDIT_UNIT`): Claude Pro, Codex Plus. A login is worth its plan's
 *     size in credits: Claude Pro 1, Max 5, Ultra 10; Codex Plus 1, Pro 100 (`prolite`) 5, Pro 200 (`pro`) 10, Pro 500 (`promax`) 25. The Codex sizes
 *     are BY PRICE (OpenAI states no multiple, read 28 Dec 2026) and the page says so (`CODEX_BY_PRICE`). One table (`creditSizeOf`) serves the
 *     bars, Home, Status, the "comes back" line and the totals.
 *   - The size comes from the plan word the tool or maker says (`creditSizeOf`), never from a name. A login whose size is not known is
 *     counted APART ("size not known"): it is in no total, and it is never a 0.
 *   - A login's credits left are its size times the percent of its week left (whole percents are what is read, so no finer figure is
 *     drawn). What comes back at a refresh is what was used: the login fills up to its size, and nothing carries over.
 *   - Two agents on one login, and every `store: host` login of one tool, count once (that is the rule of `quotaTogether`, which
 *     decides who counts; this file asks it).
 *   - Only the kinds that have a login that counts are here: a kind with none draws nothing.
 */
import { CODEX_BY_PRICE, creditSizeOf, quotaTogether, quotaWhen } from './quota-together.ts';
import type { LoginView } from './wire.ts';

/** What one credit is: ONE definition, read the same at both makers ("Pro" would read as Codex's Pro 100 to 500 there, so the two plans are named). */
export const CREDIT_UNIT = '1 credit = a week of a $20 plan (Claude Pro, Codex Plus)';
/** The unit of each kind: the same words. */
export const CREDIT_UNITS = { claude: CREDIT_UNIT, chatgpt: CREDIT_UNIT } as const;
export type CreditKindId = keyof typeof CREDIT_UNITS;

/** The quiet line that explains a maker's number, where it needs one: Codex's sizes are by price. */
const CREDIT_NOTES: Readonly<Partial<Record<CreditKindId, string>>> = { chatgpt: CODEX_BY_PRICE };

const isCreditKind = (id: string): id is CreditKindId => Object.hasOwn(CREDIT_UNITS, id);

/** Credits in words: whole where whole, else as few decimals as say it ("62.5", "0.78"); never finer than two. */
export const creditText = (value: number): string => {
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
};

/** "Tue 9:00 AM +7.0 (9%)": when a refresh comes and how much it gives back, in credits and in percent of the total. */
export interface CreditsBack {
  readonly at: number;
  readonly words: string;
}

export interface CreditsKind {
  readonly id: CreditKindId;
  readonly label: string;
  /** "1 credit = a week of a $20 plan (Claude Pro, Codex Plus)". */
  readonly unit: string;
  /** The quiet line under the unit that says how the sizes were made ("Codex by price: ..."); absent where the sizes are the maker's own. Only where a login is counted in credits. */
  readonly note?: string;
  /** What the logins of known size are worth together; absent when none has a known size. */
  readonly total?: number;
  readonly left?: number;
  /** Whole percent of the total left. */
  readonly percent?: number;
  /** "62.5 of 80 credits left"; absent with the total (the percent is `percent`: it stands once, as the big number). */
  readonly line?: string;
  /** "Tue 9:00 AM: 52% becomes 80%": what the next refresh makes of the percent; absent when none comes. */
  readonly becomes?: string;
  /** The coming refreshes in order of time, the ones that give credits back. */
  readonly back: readonly CreditsBack[];
  /** How many logins the total and the percent are made of (those of known size that were read): "N of M logins" is said whenever N is smaller than M. */
  readonly counted: number;
  /** Logins that count but whose size is not known: named, in no total, never 0. */
  readonly notKnown: readonly { readonly id: string; readonly name: string }[];
}

const LABELS: Readonly<Record<CreditKindId, string>> = { claude: 'Claude', chatgpt: 'Codex' };

/** The credits of every kind that has a login that counts, Claude first. */
export function creditsOf(logins: readonly LoginView[], now: number, zone?: string): readonly CreditsKind[] {
  const rows = quotaTogether(logins, now, zone).rows.filter(row => row.counts && isCreditKind(row.kindId));
  const kinds: CreditsKind[] = [];
  for (const id of Object.keys(CREDIT_UNITS) as CreditKindId[]) {
    const mine = rows.filter(row => row.kindId === id);
    if (mine.length === 0) continue;
    const sized = mine.flatMap(row => {
      const size = creditSizeOf(id, row.size);
      return size === undefined || row.week === undefined ? [] : [{ row, size, left: (size * row.week) / 100 }];
    });
    const notKnown = mine
      .filter(row => creditSizeOf(id, row.size) === undefined)
      .map(row => ({ id: row.id, name: row.screen.name }));
    const total = sized.reduce((sum, each) => sum + each.size, 0);
    const left = sized.reduce((sum, each) => sum + each.left, 0);
    // The refreshes still to come: logins that refill within one minute are one line, and a full week gives nothing back.
    const comes = new Map<number, number>();
    for (const each of sized) {
      const at = each.row.weekResetsAt;
      if (at === undefined || at <= now || each.size - each.left <= 0) continue;
      const minute = Math.floor(at / 60_000) * 60_000;
      comes.set(minute, (comes.get(minute) ?? 0) + (each.size - each.left));
    }
    const back = [...comes]
      .sort(([a], [b]) => a - b)
      .map(([at, credits]) => ({
        at,
        words: `${quotaWhen(at, now, zone, 'short')} +${creditText(credits)} (${String(Math.round((credits / total) * 100))}%)`,
      }));
    const percent = total === 0 ? undefined : Math.round((left / total) * 100);
    const first = back[0];
    const after =
      first === undefined || total === 0
        ? undefined
        : Math.min(100, Math.round(((left + (comes.get(first.at) ?? 0)) / total) * 100));
    kinds.push({
      id,
      label: LABELS[id],
      unit: CREDIT_UNITS[id],
      ...(sized.length === 0 || CREDIT_NOTES[id] === undefined ? {} : { note: CREDIT_NOTES[id] }),
      ...(total === 0 ? {} : { total, left: Math.round(left * 100) / 100, percent }),
      ...(total === 0
        ? {}
        : {
            line: `${creditText(left)} of ${creditText(total)} credit${total === 1 ? '' : 's'} left`,
          }),
      ...(first === undefined || after === undefined || percent === undefined
        ? {}
        : { becomes: `${quotaWhen(first.at, now, zone, 'short')}: ${String(percent)}% becomes ${String(after)}%` }),
      back,
      counted: sized.length,
      notKnown,
    });
  }
  return kinds;
}

/** "Size not known for cal, dan: counted apart", or nothing. It stands once on the page, naming them. */
export const notKnownWords = (names: readonly string[]): string | undefined =>
  names.length === 0 ? undefined : `Size not known for ${names.join(', ')}: counted apart`;

/** What a page draws of one maker's credits: the same words for Status and for Home, so the two never say two numbers for one thing. */
export interface CreditsPage {
  readonly line?: string;
  readonly percent?: number;
  readonly becomes?: string;
  readonly back: readonly string[];
  readonly unit: string;
  readonly note?: string;
  readonly notKnown?: string;
  readonly counted: number;
}

/** The credits of each maker as a page draws them, by maker id. */
export function creditViews(credits: readonly CreditsKind[]): ReadonlyMap<string, CreditsPage> {
  return new Map(
    credits.map(kind => {
      const notKnown = notKnownWords(kind.notKnown.map(each => each.name));
      const view: CreditsPage = {
        ...(kind.line === undefined ? {} : { line: kind.line }),
        ...(kind.percent === undefined ? {} : { percent: kind.percent }),
        ...(kind.becomes === undefined ? {} : { becomes: kind.becomes }),
        back: kind.back.map(each => each.words),
        unit: kind.unit,
        ...(kind.note === undefined ? {} : { note: kind.note }),
        counted: kind.counted,
        ...(notKnown === undefined ? {} : { notKnown }),
      };
      return [kind.id, view] as const;
    }),
  );
}

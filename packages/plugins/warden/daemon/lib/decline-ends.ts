import type { MachineMembersStore } from './machine-notices.ts';

/**
 * The ref the declines are kept under, beside the Warden's other memories: a daemon restart keeps the count.
 */
export const DECLINE_ENDS_REF = 'warden:command-declines';

/** A run of declines ends at this many in a row: the next dangerous question is left standing. */
const IN_A_ROW = 3;
/** "In a row" means no longer than this between one No and the next. */
const ROW_GAP_MS = 15 * 60_000;
/** Whatever stands between, this many No for one ferret inside {@link WINDOW_MS} end it too. */
const IN_A_WINDOW = 10;
const WINDOW_MS = 60 * 60_000;
/** At most this many times are kept per ferret (the most recent). */
const KEPT = IN_A_WINDOW;

/**
 * One ferret's count, as it is kept in a `MachineMembersStore` (a list of strings per key):
 * `L:<launch>`, `S:<declines in a row>`, `T:<when the last one was, ms>` and up to {@link KEPT} `N:<ms>` of the No.
 */
interface Count {
  readonly launch: string;
  readonly row: number;
  readonly last: number;
  readonly times: readonly number[];
}

const encode = (count: Count): readonly string[] => [
  `L:${count.launch}`,
  `S:${String(count.row)}`,
  `T:${String(count.last)}`,
  ...count.times.map(time => `N:${String(time)}`),
];

const whole = (text: string): number | undefined => {
  const value = Number(text);
  return text !== '' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
};

/** What a kept list says, or `undefined` for a list that is not one of ours (a doubt, never a guess). */
function decode(list: readonly string[]): Count | undefined {
  const launch = list.find(item => item.startsWith('L:'))?.slice(2);
  const row = whole(list.find(item => item.startsWith('S:'))?.slice(2) ?? '');
  const last = whole(list.find(item => item.startsWith('T:'))?.slice(2) ?? '');
  const times = list.filter(item => item.startsWith('N:')).map(item => whole(item.slice(2)));
  if (launch === undefined || row === undefined || last === undefined) return undefined;
  if (times.some(time => time === undefined)) return undefined;
  return { launch, row, last, times: times as number[] };
}

/** Everything about a ferret has lapsed once its last No is older than the longest window: it is forgotten, gone or not. */
const lapsed = (count: Count, nowMs: number): boolean => nowMs - count.last > WINDOW_MS;

/**
 * THE TWO ENDS OF THE WARDEN'S NO, for a Claude command question of a ferret that works alone.
 *
 * The Warden answers a dangerous command with Esc and a hint (a No). Without an end that repeats for ever and nobody is told, so
 * the next dangerous question is left standing instead — no key, the lead told once, the owner shown it — after
 *
 * - **3 No in a row**: no Yes by the Warden and no answer by a person between them, and never more than 15 minutes between
 *   one and the next; the commands may differ; or
 * - **10 No in 60 minutes**, whatever stands between (a Yes between does not break this one).
 *
 * A new launch of the ferret starts at 0. The count is kept in the store under {@link DECLINE_ENDS_REF}, so a daemon restart
 * keeps it. Every call is TOTAL: a store that cannot be read or written never throws into the command question; an unreadable
 * store (or a list that is not ours) makes {@link DeclineEnds.ended} true, because no key is typed at a doubt.
 */
export class DeclineEnds {
  constructor(private readonly store: MachineMembersStore) {}

  /** The Warden sent one No (Esc and the hint) for this ferret's command question. */
  async declined(ferret: string, launch: string, nowMs: number): Promise<void> {
    try {
      const kept = await this.store.read();
      const read = ferret in kept ? decode(kept[ferret] ?? []) : undefined;
      // A new launch, a list that is not ours, or a gap of more than 15 minutes starts the row again; the 60 minute window keeps
      // its own times (they are dropped below as they age out), except for a new launch, which starts at 0.
      const same = read?.launch === launch ? read : undefined;
      const row = same !== undefined && nowMs - same.last <= ROW_GAP_MS ? same.row + 1 : 1;
      const times = [...(same?.times ?? []).filter(time => nowMs - time <= WINDOW_MS), nowMs].slice(-KEPT);
      await this.store.write(this.kept(kept, nowMs, { [ferret]: encode({ launch, row, last: nowMs, times }) }));
    } catch {
      // The count is a safeguard, never a reason for a question to go unhandled: an unwritten No only delays the end.
    }
  }

  /** A person answered the standing question: the count starts from 0. */
  async answered(ferret: string): Promise<void> {
    await this.forget(ferret, 'all');
  }

  /** The Warden said Yes: the row starts from 0 (the No in the last hour still count). */
  async approved(ferret: string): Promise<void> {
    await this.forget(ferret, 'row');
  }

  /**
   * Whether the NEXT dangerous question of this ferret is left standing: 3 No in a row (the last of them at most 15 minutes
   * ago) or 10 No in the last 60 minutes. A different launch is a count of 0. A store that cannot be read, or a list that is
   * not ours, is `true`: at a doubt no key is typed.
   */
  async ended(ferret: string, launch: string, nowMs: number): Promise<boolean> {
    try {
      const kept = await this.store.read();
      if (!(ferret in kept)) return false;
      const count = decode(kept[ferret] ?? []);
      if (count === undefined) return true;
      if (count.launch !== launch) return false;
      const inARow = count.row >= IN_A_ROW && nowMs - count.last <= ROW_GAP_MS;
      const inAWindow = count.times.filter(time => nowMs - time <= WINDOW_MS).length >= IN_A_WINDOW;
      return inARow || inAWindow;
    } catch {
      return true;
    }
  }

  private async forget(ferret: string, what: 'row' | 'all'): Promise<void> {
    try {
      const kept = await this.store.read();
      if (!(ferret in kept)) return;
      const count = decode(kept[ferret] ?? []);
      // A list that is not ours is dropped: it can only have made `ended` say true, and a person's answer clears it.
      const next =
        what === 'all' || count === undefined ? undefined : encode({ ...count, row: 0, last: count.last });
      const { [ferret]: _gone, ...rest } = kept;
      await this.store.write(next === undefined ? rest : { ...rest, [ferret]: next });
    } catch {
      // Total, as above.
    }
  }

  /** The kept lists with `changes` applied, and every ferret whose count has lapsed (gone ferrets included) forgotten. */
  private kept(
    kept: Readonly<Record<string, readonly string[]>>,
    nowMs: number,
    changes: Readonly<Record<string, readonly string[]>>,
  ): Readonly<Record<string, readonly string[]>> {
    const merged = { ...kept, ...changes };
    return Object.fromEntries(
      Object.entries(merged).filter(([, list]) => {
        const count = decode(list);
        return count === undefined || !lapsed(count, nowMs);
      }),
    );
  }
}

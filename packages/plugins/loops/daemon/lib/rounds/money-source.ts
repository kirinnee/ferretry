/** The one bridge from loop membership to Usage. No transcript parsing or independent pricing here. */
import type { SessionSpend, UsageApi } from '@ferretry/plugin-usage/contract';
import type { MoneySession } from './money.ts';

export interface MoneyMember extends Omit<MoneySession, 'usdMicros' | 'unknown'> {
  readonly intent?: string | null;
  readonly readProblem?: string;
  readonly startUsdMicros?: number;
  readonly closed?: boolean;
  readonly finalPartial?: boolean;
  /** Only the final whole read of a stopped ferret is retained across archival. Never a running sum. */
  readonly finalUsdMicros?: number;
  /** A complete roster proved the saved intent never launched. It holds capacity, not an unread transcript. */
  readonly unlaunched?: boolean;
}

/** A running ferret's figure not read for this long is OLD: it still counts as a floor, but what it spends now is not known. */
/** A read stamped later than this after now was made on a clock that has been set back since: it is old. */
const FUTURE_SLACK_MS = 5_000;
const MONEY_STALE_MS = 75_000;

export interface MoneySource {
  read(members: readonly MoneyMember[]): Promise<readonly MoneySession[]>;
  /** The last Usage snapshot, for immediate owner detach; not a second running total. */
  latestRaw(ferret: string): number | undefined;
}

/** The one reason a member's spend is unknown because of its own agents; the stop sentence names the ferret (`money-words.ts`). */
const INNER_AGENTS_UNREAD = 'Its agent files could not be read, so whether it started agents of its own is not known.';
const INNER_AGENTS_UNKNOWN = 'It started agents of its own, and we cannot see what they spent.';

type Figures = Pick<MoneySession, 'usdMicros' | 'unknown' | 'notReadYet' | 'because'>;
/** Another reason took its place: neither "not read yet" nor what Usage named is the reason any more. */
const OTHER_REASON = { notReadYet: undefined, because: undefined, stale: undefined } as const;

const figures = (spend: SessionSpend | undefined): Figures => {
  if (spend === undefined) return { unknown: 'Usage has not read this ferret’s spend yet.', notReadYet: true };
  // Usage's NAMED reason, never its sentence. Beside a figure that is still current it says nothing: only an unknown spend is asked why.
  const priceList =
    spend.incompleteBecause === 'price-list' || spend.incompleteBecause === 'earlier-conversation'
      ? { because: spend.incompleteBecause }
      : {};
  if (!('cost' in spend))
    return { unknown: spend.note, ...(spend.status === 'pending' ? { notReadYet: true } : {}), ...priceList };
  const unknown =
    spend.cost.unpricedCalls > 0
      ? `${spend.cost.why ?? 'A model has no price.'} Set its price in Usage’s price list.`
      : spend.status === 'partial'
        ? (spend.note ?? 'Its transcript has only been read in part.')
        : undefined;
  return {
    usdMicros: spend.cost.usdMicros,
    ...(unknown === undefined ? {} : { unknown }),
    ...priceList,
    ...(spend.cost.unpricedCalls > 0 ? { because: 'price' as const } : {}),
  };
};

export function moneySource(input: {
  /** The clock that judges a running ferret's figure old (see `MONEY_STALE_MS`). Left out, nothing is judged old: the bare arithmetic of a read. */
  readonly nowMs?: () => number;
  readonly usage: () => Pick<UsageApi, 'sessionSpend'> | undefined;
  readonly rememberFinal: (member: MoneyMember, usdMicros: number) => Promise<void>;
  /** The agents a member's harness started inside itself (the newest time written in their files); absent: nothing is looked at. */
  readonly innerAgents?: (
    ferret: string,
    sinceMs: number,
  ) => Promise<{ readonly lastUsageAtMs?: number; readonly unreadable?: true } | undefined>;
}): MoneySource {
  const lastKnown = new Map<string, number>();
  /** 'agents': one wrote usage after the membership began; 'unread': the look failed or took too long (never read as "no agents"). */
  const innerAgentsOf = async (member: MoneyMember): Promise<'agents' | 'unread' | undefined> => {
    if (member.closed || input.innerAgents === undefined) return undefined;
    try {
      const seen = await input.innerAgents(member.id, member.startedAt);
      if (seen?.lastUsageAtMs !== undefined && seen.lastUsageAtMs >= member.startedAt) return 'agents';
      return seen?.unreadable === true ? 'unread' : undefined;
    } catch {
      return 'unread';
    }
  };
  return {
    latestRaw: ferret => lastKnown.get(ferret),
    read: async members => {
      const wanted = members.filter(
        member =>
          !member.closed &&
          !member.unlaunched &&
          (member.live || member.finalUsdMicros === undefined || member.finalPartial),
      );
      // One call PER member, side by side: a file that hangs or throws leaves only ITS member unread (unknown, never zero), never every run.
      let usage: ReturnType<typeof input.usage>;
      try {
        usage = input.usage();
      } catch {
        usage = undefined; // a port that throws is unreachable Usage: unknown, never zero
      }
      const reads = new Map<string, SessionSpend>();
      const unreached = new Set<string>();
      await Promise.all(
        wanted.map(async member => {
          try {
            if (usage === undefined) throw new Error('Usage is not running');
            // The money look is read BEFORE every page and list that asks for the same ferrets: a loop's figure must not age behind them.
            const read = (await usage.sessionSpend([member.id], { first: true })).get(member.id);
            if (read !== undefined) reads.set(member.id, read);
          } catch {
            unreached.add(member.id);
          }
        }),
      );
      return await Promise.all(
        members.map(async member => {
          if (member.unlaunched) return { ...member, usdMicros: 0 };
          const baseline = member.startUsdMicros ?? 0;
          if (member.closed || (!member.live && member.finalUsdMicros !== undefined && !member.finalPartial))
            return {
              ...member,
              usdMicros:
                member.finalUsdMicros === undefined ? undefined : Math.max(0, member.finalUsdMicros - baseline),
              ...(member.finalUsdMicros === undefined
                ? { unknown: `The final spend of ${member.id} is not known.` }
                : {}),
            };
          const read = reads.get(member.id);
          // A RUNNING ferret's figure that is old (no time, or not read for 75 s: the price list could not be read, the reader is behind or
          // hangs) keeps counting as a floor, but it is no longer known what it spends now. It was a current figure for ever before.
          const old =
            member.live &&
            read !== undefined &&
            'cost' in read &&
            input.nowMs !== undefined &&
            // A read "from the future" (the clock was set back since) is old too: never current, never final.
            (read.readAtMs === undefined ||
              input.nowMs() - read.readAtMs > MONEY_STALE_MS ||
              read.readAtMs > input.nowMs() + FUTURE_SLACK_MS);
          const figured: Figures = unreached.has(member.id)
            ? { unknown: 'Usage could not be reached.' }
            : figures(read);
          const reported: Figures =
            old && figured.unknown === undefined
              ? { ...figured, unknown: 'Its spend was last read too long ago to be current.' }
              : figured;
          // A floor never falls: only a WHOLE read may lower a figure. A partial read (a fresh conversation after a move, a first
          // bite after a restart) keeps the highest of what it reads, what was last known and what is stored.
          const whole = read?.status === 'read' && reported.unknown === undefined;
          const held = Math.max(lastKnown.get(member.id) ?? -1, member.finalUsdMicros ?? -1);
          const cost: Figures =
            reported.usdMicros !== undefined && !whole && held > reported.usdMicros
              ? { ...reported, usdMicros: held }
              : reported;
          if (cost.usdMicros !== undefined) lastKnown.set(member.id, cost.usdMicros);
          // Agents the member started inside its own harness spend where its transcript cannot see: from the moment one wrote a
          // record with usage AFTER this membership began, its figure is a floor and its spend NOW is unknown, never 'read'. Looked at
          // BEFORE a final figure is remembered: a ferret that ends a minute after its agents began must not be stored as whole.
          const inner = await innerAgentsOf(member);
          // Usage's name for a reason counts only while the spend IS unknown: beside a figure that is still current it hides nothing.
          const named = cost.unknown !== undefined && (cost.because === 'price' || cost.because === 'price-list');
          // A read from before a stop may miss its final request. Usage's freshness stamp must confirm it.
          if (
            inner === undefined &&
            !member.live &&
            read?.status === 'read' &&
            cost.unknown === undefined &&
            cost.usdMicros !== undefined &&
            read.readAtMs !== undefined &&
            member.endedAt !== null &&
            read.readAtMs >= member.endedAt &&
            (input.nowMs === undefined || read.readAtMs <= input.nowMs() + FUTURE_SLACK_MS)
          )
            await input.rememberFinal(member, cost.usdMicros);
          const raw = cost.usdMicros ?? lastKnown.get(member.id) ?? member.finalUsdMicros;
          return {
            ...member,
            ...cost,
            ...(old ? { stale: true as const } : {}),
            // A price somebody can set is said first; agents of its own before anything that only needs time.
            ...(inner === 'agents' && !named
              ? { ...OTHER_REASON, unknown: INNER_AGENTS_UNKNOWN, because: 'inner-agents' as const }
              : {}),
            ...(inner === 'unread' && !named
              ? { ...OTHER_REASON, unknown: INNER_AGENTS_UNREAD, because: 'agents-unread' as const }
              : {}),
            usdMicros: raw === undefined ? undefined : Math.max(0, raw - baseline),
            ...(inner === undefined &&
            !member.live &&
            member.endedAt !== null &&
            raw !== undefined &&
            read?.status === 'read' &&
            cost.unknown === undefined &&
            (read.readAtMs === undefined || read.readAtMs < member.endedAt)
              ? { finalPending: true, unknown: undefined }
              : {}),
            ...(member.readProblem === undefined
              ? {}
              : { ...OTHER_REASON, unknown: member.readProblem, because: 'record-unread' as const }),
            ...(raw !== undefined && raw < baseline
              ? { ...OTHER_REASON, unknown: 'The spend reading precedes this membership’s starting figure.' }
              : {}),
          };
        }),
      );
    },
  };
}

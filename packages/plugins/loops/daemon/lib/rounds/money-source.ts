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

export interface MoneySource {
  read(members: readonly MoneyMember[]): Promise<readonly MoneySession[]>;
  /** The last Usage snapshot, for immediate owner detach; not a second running total. */
  latestRaw(ferret: string): number | undefined;
}

const figures = (spend: SessionSpend | undefined): Pick<MoneySession, 'usdMicros' | 'unknown'> => {
  if (spend === undefined) return { unknown: 'Usage has not read this ferret’s spend yet.' };
  if (!('cost' in spend)) return { unknown: spend.note };
  const unknown =
    spend.cost.unpricedCalls > 0
      ? `${spend.cost.why ?? 'A model has no price.'} Set its price in Usage’s price list.`
      : spend.status === 'partial'
        ? (spend.note ?? 'Its transcript has only been read in part.')
        : undefined;
  return { usdMicros: spend.cost.usdMicros, ...(unknown === undefined ? {} : { unknown }) };
};

export function moneySource(input: {
  readonly usage: () => Pick<UsageApi, 'sessionSpend'> | undefined;
  readonly rememberFinal: (member: MoneyMember, usdMicros: number) => Promise<void>;
}): MoneySource {
  const lastKnown = new Map<string, number>();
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
            const read = (await usage.sessionSpend([member.id])).get(member.id);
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
          const reported: Pick<MoneySession, 'usdMicros' | 'unknown'> = unreached.has(member.id)
            ? { unknown: 'Usage could not be reached.' }
            : figures(read);
          // A floor never falls: only a WHOLE read may lower a figure. A partial read (a fresh conversation after a move, a first
          // bite after a restart) keeps the highest of what it reads, what was last known and what is stored.
          const whole = read?.status === 'read' && reported.unknown === undefined;
          const held = Math.max(lastKnown.get(member.id) ?? -1, member.finalUsdMicros ?? -1);
          const cost: Pick<MoneySession, 'usdMicros' | 'unknown'> =
            reported.usdMicros !== undefined && !whole && held > reported.usdMicros
              ? { ...reported, usdMicros: held }
              : reported;
          if (cost.usdMicros !== undefined) lastKnown.set(member.id, cost.usdMicros);
          // A read from before a stop may miss its final request. Usage's freshness stamp must confirm it.
          if (
            !member.live &&
            read?.status === 'read' &&
            cost.unknown === undefined &&
            cost.usdMicros !== undefined &&
            read.readAtMs !== undefined &&
            member.endedAt !== null &&
            read.readAtMs >= member.endedAt
          )
            await input.rememberFinal(member, cost.usdMicros);
          const raw = cost.usdMicros ?? lastKnown.get(member.id) ?? member.finalUsdMicros;
          return {
            ...member,
            ...cost,
            usdMicros: raw === undefined ? undefined : Math.max(0, raw - baseline),
            ...(!member.live &&
            member.endedAt !== null &&
            raw !== undefined &&
            read?.status === 'read' &&
            cost.unknown === undefined &&
            (read.readAtMs === undefined || read.readAtMs < member.endedAt)
              ? { finalPending: true, unknown: undefined }
              : {}),
            ...(member.readProblem === undefined ? {} : { unknown: member.readProblem }),
            ...(raw !== undefined && raw < baseline
              ? { unknown: 'The spend reading precedes this membership’s starting figure.' }
              : {}),
          };
        }),
      );
    },
  };
}

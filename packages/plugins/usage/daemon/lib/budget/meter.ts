import type { FerretSummary, FerretsApi, TurnUsage } from '@ferretry/core-ferrets/contract';
import { epochMs, instantFromEpochMs } from '@ferretry/std';
import type { BudgetSpan } from '../../../contract/index.ts';
import type { Pricer } from '../pricing/pricer.ts';

/** Spend is counted in quarter hours: every time zone's midnight falls on one. */
const SLOT_MS = 15 * 60_000;

export interface MeteredSpend {
  readonly usdMicros: number;
  /** Turns with no price: the sum is a floor. */
  readonly unpriced: number;
  /** A ferret on the login could not be read: the sum is a floor. */
  readonly partial: boolean;
}

interface Track {
  login: string;
  /** The last turn read; the next read starts there. */
  readToMs: number;
  unreadable: boolean;
  /** By turn number, so a turn read twice, or finished since, is counted once. */
  readonly turns: Map<number, { readonly login: string; readonly slot: number; readonly micros: number | undefined }>;
}

const microsOf = (turn: TurnUsage, prices: Pricer): number | undefined => {
  const price = prices.price({
    model: turn.model,
    at: epochMs(turn.at),
    input: turn.inputTokens,
    output: turn.outputTokens,
    cacheRead: turn.cacheReadTokens ?? 0,
    cacheWrite: turn.cacheWriteTokens ?? 0,
  });
  return price.kind === 'priced' ? price.micros : undefined;
};

/** What each budgeted login spent since the start of the week, read a few turns at a time. */
export function spendMeter(ferrets: Pick<FerretsApi, 'list' | 'turnUsage'>, prices: () => Promise<Pricer>) {
  const tracks = new Map<string, Track>();
  let since: number | undefined;
  let measured = false;

  const readTurns = async ({ id }: FerretSummary, track: Track, sinceMs: number, pricer: Pricer): Promise<void> => {
    const turns = await ferrets.turnUsage(id, instantFromEpochMs(track.readToMs)).catch(() => undefined);
    track.unreadable = turns === undefined;
    for (const turn of turns ?? []) {
      const atMs = epochMs(turn.at);
      if (!Number.isFinite(atMs) || atMs < sinceMs) continue;
      // An earlier turn stays on its login. The last one is read again, so it follows a ferret that moved.
      const slot = Math.floor(atMs / SLOT_MS);
      track.turns.set(turn.turn, { login: track.login, slot, micros: microsOf(turn, pricer) });
      track.readToMs = Math.max(track.readToMs, atMs);
    }
  };

  return {
    measured: (): boolean => measured,
    refresh: async (sinceMs: number, logins: ReadonlySet<string>): Promise<void> => {
      if (since === undefined || sinceMs < since) tracks.clear();
      since = sinceMs;
      for (const { turns } of tracks.values())
        for (const [turn, { slot }] of turns) if (slot < Math.floor(sinceMs / SLOT_MS)) turns.delete(turn);

      const list = await ferrets.list();
      const pricer = await prices();
      for (const ferret of list) {
        const { id, login } = ferret;
        if (login === undefined || !logins.has(login)) continue;
        if (ferret.state === 'stopped' && epochMs(ferret.stateAt) < sinceMs) continue;
        const track = tracks.get(id) ?? { login, readToMs: sinceMs, unreadable: false, turns: new Map() };
        track.login = login;
        track.readToMs = Math.max(track.readToMs, sinceMs);
        tracks.set(id, track);
        await readTurns(ferret, track, sinceMs, pricer);
      }
      measured = true;
    },
    spent: (login: string, { startMs, endMs }: BudgetSpan): MeteredSpend => {
      const all = [...tracks.values()];
      const inSpan = all
        .flatMap(track => [...track.turns.values()])
        .filter(
          turn =>
            turn.login === login &&
            turn.slot >= Math.floor(startMs / SLOT_MS) &&
            turn.slot < Math.ceil(endMs / SLOT_MS),
        );
      return {
        usdMicros: inSpan.reduce((sum, turn) => sum + (turn.micros ?? 0), 0),
        unpriced: inSpan.filter(turn => turn.micros === undefined).length,
        partial: all.some(track => track.unreadable && track.login === login),
      };
    },
  };
}

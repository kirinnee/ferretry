import type { CommandCost, CommandGroupRow } from '../../contract/index.ts';
import type {
  CommandCostEntry,
  CommandCostMarker,
  CommandCostSession,
  CommandCostStore,
} from '../../daemon/lib/analytics/command-costs.ts';

/** A row of the contract with every number named by the test and the rest zero. */
export const groupRow = (
  group: CommandGroupRow['group'],
  overrides: Partial<CommandGroupRow> = {},
): CommandGroupRow => ({
  group,
  runs: 1,
  failed: 0,
  totalMs: 1_000,
  slowestMs: 1_000,
  endUnknown: 0,
  outputTokens: { tokens: 100, estimated: true },
  usdFirst: 10,
  usdCarried: 30,
  unpricedRequests: 0,
  ...overrides,
});

/** A cost whose rows and other add up to its input, as the contract requires. */
export const costOf = (
  rows: readonly CommandGroupRow[],
  other = 60,
  partial: CommandCost['partial'] = null,
): CommandCost => ({
  rows,
  inputUsdMicros: other + rows.reduce((total, row) => total + (row.usdFirst ?? 0) + (row.usdCarried ?? 0), 0),
  otherInputUsdMicros: other,
  partial,
});

/** The command store held in memory: what the sqlite one answers, for tests that are not about the file. */
export class MemoryCommandStore implements CommandCostStore {
  readonly entries = new Map<string, CommandCostEntry>();
  sessions: readonly CommandCostSession[] = [];

  commandMarkers(): ReadonlyMap<string, CommandCostMarker> {
    return new Map(
      [...this.entries].map(([id, entry]) => [
        id,
        {
          state: entry.cost === undefined ? 'unread' : 'counted',
          readAt: entry.readAt,
          rulesVersion: entry.rulesVersion,
          pricedWith: entry.pricedWith,
          unpriced:
            entry.cost !== undefined &&
            (entry.cost.rows.some(row => row.unpricedRequests > 0) || entry.cost.partial !== null),
        },
      ]),
    );
  }

  commandCosts(sessions: readonly string[], rulesVersion: number): ReadonlyMap<string, CommandCost> {
    return new Map(
      sessions.flatMap(id => {
        const entry = this.entries.get(id);
        return entry?.cost === undefined || entry.rulesVersion !== rulesVersion ? [] : [[id, entry.cost] as const];
      }),
    );
  }

  commandSessions(): readonly CommandCostSession[] {
    return this.sessions;
  }

  writeCommandCosts(entries: readonly CommandCostEntry[]): void {
    for (const entry of entries) this.entries.set(entry.session, entry);
  }
}

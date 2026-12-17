/** What was spent today, read from Usage (Work wiring E5): one query per scope with a limit, the day read in the owner's zone. */
import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardProjectId } from '../../../contract/index.ts';
import { dayIn, UsageSpend } from '../../../daemon/adapters/usage-spend.ts';

const P = 'p1' as BoardProjectId;
const Q = 'q1' as BoardProjectId;
const row = (value: number | null, knownSum?: number) => ({
  equivalentApiCostUsdMicros: { value, known: 1, total: 2, ...(knownSum === undefined ? {} : { knownSum }) },
  sessions: 2,
});

const adapter = (answers: readonly unknown[], folders: Record<string, string | undefined> = {}) => {
  const queries: { query?: string; timeZone?: string }[] = [];
  let next = 0;
  const spend = new UsageSpend({
    usage: {
      insights: async request => {
        queries.push(request);
        return answers[next++] as never;
      },
    },
    folderOf: async project => folders[project],
    nowMs: () => Date.parse('2026-12-17T06:30:00.000Z'),
    zone: 'America/Los_Angeles',
  });
  return { spend, queries };
};

describe('the day', () => {
  it('should be the calendar day in the zone, not in UTC', () => {
    should(dayIn('America/Los_Angeles', Date.parse('2026-12-17T06:30:00.000Z'))).equal('2026-12-16');
    should(dayIn('UTC', Date.parse('2026-12-17T06:30:00.000Z'))).equal('2026-12-17');
  });
});

describe('what was spent today', () => {
  it('should read the machine with one query over the day, and a project by its folder', async () => {
    // Arrange
    const { spend, queries } = adapter(
      [
        { kind: 'aggregate', results: [row(3_000_000)] },
        { kind: 'aggregate', results: [row(12_500_000)] },
      ],
      { [P]: '/work/p' },
    );

    // Act
    const spent = await spend.spent({ machine: true, projects: [P] });

    // Assert
    should(spent.byProject.get(P)).equal(3);
    should(spent.machine).equal(12.5);
    should(queries).deepEqual([
      { query: 'sum(cost_usd) {cwd="/work/p*"} [2026-12-16..2026-12-16]', timeZone: 'America/Los_Angeles' },
      { query: 'sum(cost_usd)  [2026-12-16..2026-12-16]', timeZone: 'America/Los_Angeles' },
    ]);
  });

  it('should read nothing for a scope with no limit', async () => {
    // Arrange
    const { spend, queries } = adapter([]);

    // Act
    const spent = await spend.spent({ machine: false, projects: [] });

    // Assert
    should(spent).deepEqual({ machine: undefined, byProject: new Map() });
    should(queries).deepEqual([]);
  });

  it('should count a project with no folder as nothing spent, without asking', async () => {
    // Arrange
    const { spend, queries } = adapter([]);

    // Act
    const spent = await spend.spent({ machine: false, projects: [Q] });

    // Assert
    should(spent.byProject.get(Q)).equal(0);
    should(queries).deepEqual([]);
  });

  it('should count no sessions as nothing, and an answer that is not a total as nothing', async () => {
    // Arrange
    const { spend } = adapter(
      [
        { kind: 'aggregate', results: [] },
        { kind: 'raw', results: [] },
      ],
      { [P]: '/w', [Q]: '/x' },
    );

    // Act
    const spent = await spend.spent({ machine: false, projects: [P, Q] });

    // Assert
    should([...spent.byProject]).deepEqual([
      [P, 0],
      [Q, 0],
    ]);
  });

  it('should use what the priced sessions add up to when the total is unknown, and zero when none is priced', async () => {
    // Arrange
    const { spend } = adapter([
      { kind: 'aggregate', results: [row(null, 2_000_000)] },
      { kind: 'aggregate', results: [row(null)] },
    ]);

    // Act
    const spent = await spend.spent({ machine: true, projects: [] });
    const none = await spend.spent({ machine: true, projects: [] });

    // Assert
    should(spent.machine).equal(2);
    should(none.machine).equal(0);
  });

  it('should quote a folder with spaces and quotes in it as one value', async () => {
    // Arrange
    const { spend, queries } = adapter([{ kind: 'aggregate', results: [] }], { [P]: '/my "work"/p q' });

    // Act
    await spend.spent({ machine: false, projects: [P] });

    // Assert
    should(queries[0]?.query).equal('sum(cost_usd) {cwd="/my \\"work\\"/p q*"} [2026-12-16..2026-12-16]');
  });
});

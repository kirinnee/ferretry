/** What was spent today, read from Usage (Work wiring E5): one query per scope with a limit, the day read in the owner's zone. */
import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardProjectId } from '../../../contract/index.ts';
import { dayIn, isUnder, UsageSpend } from '../../../daemon/adapters/usage-spend.ts';

const P = 'p1' as BoardProjectId;
const Q = 'q1' as BoardProjectId;
const row = (value: number | null, knownSum?: number, cwd?: string) => ({
  labels: cwd === undefined ? {} : { cwd },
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
        { kind: 'aggregate', results: [row(3_000_000, undefined, '/work/p')] },
        { kind: 'aggregate', results: [row(12_500_000)] },
      ],
      { [P]: '/work/p' },
    );

    // Act
    const spent = await spend.spent({ machine: true, projects: [P] });

    // Assert: whole micros, no float
    should(spent.byProjectMicros.get(P)).equal(3_000_000);
    should(spent.machineMicros).equal(12_500_000);
    should(queries).deepEqual([
      { query: 'sum(cost_usd) by (cwd) {cwd="/work/p*"} [2026-12-16..2026-12-16]', timeZone: 'America/Los_Angeles' },
      { query: 'sum(cost_usd)  [2026-12-16..2026-12-16]', timeZone: 'America/Los_Angeles' },
    ]);
  });

  it('should read nothing for a scope with no limit', async () => {
    // Arrange
    const { spend, queries } = adapter([]);

    // Act
    const spent = await spend.spent({ machine: false, projects: [] });

    // Assert
    should(spent).deepEqual({ machineMicros: undefined, byProjectMicros: new Map() });
    should(queries).deepEqual([]);
  });

  it('should count a project with no folder as nothing spent, without asking', async () => {
    // Arrange
    const { spend, queries } = adapter([]);

    // Act
    const spent = await spend.spent({ machine: false, projects: [Q] });

    // Assert
    should(spent.byProjectMicros.get(Q)).equal(0);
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
    should([...spent.byProjectMicros]).deepEqual([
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
    should(spent.machineMicros).equal(2_000_000);
    should(none.machineMicros).equal(0);
  });

  it('should quote a folder with spaces and quotes in it as one value', async () => {
    // Arrange
    const { spend, queries } = adapter([{ kind: 'aggregate', results: [] }], { [P]: '/my "work"/p q' });

    // Act
    await spend.spent({ machine: false, projects: [P] });

    // Assert
    should(queries[0]?.query).equal('sum(cost_usd) by (cwd) {cwd="/my \\"work\\"/p q*"} [2026-12-16..2026-12-16]');
  });

  it('should count the folder and what is under it, and never a sibling that shares its prefix', async () => {
    // Arrange: the glob `/work/p*` also reaches /work/project2 ($4); only /work/p ($0) and its worktree ($2) are the project's
    const { spend } = adapter(
      [
        {
          kind: 'aggregate',
          results: [
            row(0, undefined, '/work/p'),
            row(2_000_000, undefined, '/work/p/.worktrees/x'),
            row(4_000_000, undefined, '/work/project2'),
          ],
        },
      ],
      { [P]: '/work/p' },
    );

    // Act
    const spent = await spend.spent({ machine: false, projects: [P] });

    // Assert
    should(spent.byProjectMicros.get(P)).equal(2_000_000);
  });

  it('should read a * or ? in a folder name as the letter it is, not a wildcard', async () => {
    // Arrange: the glob `/work/q**` would also reach /work/qa; $3 is the project's, $4 is a stranger's
    const { spend } = adapter(
      [
        {
          kind: 'aggregate',
          results: [row(3_000_000, undefined, '/work/q*/sub'), row(4_000_000, undefined, '/work/qa')],
        },
        {
          kind: 'aggregate',
          results: [row(1_000_000, undefined, '/work/r?'), row(8_000_000, undefined, '/work/rx')],
        },
      ],
      { [P]: '/work/q*', [Q]: '/work/r?' },
    );

    // Act
    const spent = await spend.spent({ machine: false, projects: [P, Q] });

    // Assert
    should(spent.byProjectMicros.get(P)).equal(3_000_000);
    should(spent.byProjectMicros.get(Q)).equal(1_000_000);
  });

  it('should add whole micros, so three tenths are exactly three tenths', async () => {
    // Arrange: 0.1 + 0.1 + 0.1 is 0.30000000000000004 as floats
    const { spend } = adapter(
      [
        {
          kind: 'aggregate',
          results: [
            row(100_000, undefined, '/work/p'),
            row(100_000, undefined, '/work/p/a'),
            row(100_000, undefined, '/work/p/b'),
          ],
        },
      ],
      { [P]: '/work/p' },
    );

    // Act
    const spent = await spend.spent({ machine: false, projects: [P] });

    // Assert
    should(spent.byProjectMicros.get(P)).equal(300_000);
  });

  it('should count a session with no folder for no project', async () => {
    const { spend } = adapter([{ kind: 'aggregate', results: [row(5_000_000)] }], { [P]: '/work/p' });
    const spent = await spend.spent({ machine: false, projects: [P] });
    should(spent.byProjectMicros.get(P)).equal(0);
  });
});

describe('what is under a folder', () => {
  it('should be the folder itself and what is below it, whatever the trailing slash', () => {
    should(isUnder('/work/p', '/work/p')).be.true();
    should(isUnder('/work/p/x/y', '/work/p')).be.true();
    should(isUnder('/work/p/x', '/work/p/')).be.true();
    should(isUnder('/work/p', '/work/p/')).be.true();
  });

  it('should never be a sibling that shares the prefix, or a parent', () => {
    should(isUnder('/work/project2', '/work/p')).be.false();
    should(isUnder('/work', '/work/p')).be.false();
    should(isUnder('/work/p-x/sub', '/work/p')).be.false();
  });

  it('should treat the root folder as holding everything', () => {
    should(isUnder('/anything', '/')).be.true();
    should(isUnder('/', '/')).be.true();
  });
});

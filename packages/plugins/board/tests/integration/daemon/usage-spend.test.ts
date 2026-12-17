/** What was spent today, read from Usage (Work wiring E5): the day read in the owner's zone, two plain sums per project folder. */
import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardProjectId } from '../../../contract/index.ts';
import { dayIn, isUnder, UsageSpend } from '../../../daemon/adapters/usage-spend.ts';

const P = 'p1' as BoardProjectId;
const Q = 'q1' as BoardProjectId;
const DAY = '[2026-12-16..2026-12-16]';
const total = (value: number | null, knownSum?: number) => ({
  kind: 'aggregate',
  results: [
    {
      labels: {},
      equivalentApiCostUsdMicros: { value, known: 1, total: 2, ...(knownSum === undefined ? {} : { knownSum }) },
      sessions: 2,
    },
  ],
});
const byCwd = (rows: readonly (readonly [string, number])[]) => ({
  kind: 'aggregate',
  results: rows.map(([cwd, value]) => ({
    labels: { cwd },
    equivalentApiCostUsdMicros: { value, known: 1, total: 1 },
    sessions: 1,
  })),
});
const nothing = { kind: 'aggregate', results: [] };

/** An adapter whose Usage answers each query from `answers` (by its exact text); a query it has no answer for throws. */
const adapter = (answers: Readonly<Record<string, unknown>>, folders: Record<string, string | undefined> = {}) => {
  const queries: { query?: string; timeZone?: string }[] = [];
  const spend = new UsageSpend({
    usage: {
      insights: async request => {
        queries.push(request);
        const answer = answers[request.query ?? ''];
        if (answer === undefined) throw new Error(`refused: ${request.query}`);
        return answer as never;
      },
    },
    folderOf: async project => {
      if (project === 'broken') throw new Error('the project list is down');
      return folders[project];
    },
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
  it('should read the machine with one query over the day, and a project by two plain sums of its folder', async () => {
    // Arrange
    const { spend, queries } = adapter(
      {
        [`sum(cost_usd) {cwd=="/work/p"} ${DAY}`]: total(3_000_000),
        [`sum(cost_usd) {cwd="/work/p/*"} ${DAY}`]: total(4_000_000),
        [`sum(cost_usd)  ${DAY}`]: total(12_500_000),
      },
      { [P]: '/work/p' },
    );

    // Act
    const spent = await spend.spent({ machine: true, projects: [P] });

    // Assert: whole micros, no float, and never a grouped query (Usage refuses one of over 100 groups)
    should(spent.byProjectMicros.get(P)).equal(7_000_000);
    should(spent.machineMicros).equal(12_500_000);
    should(spent.unread).deepEqual({ machine: false, projects: new Set() });
    should(queries.map(each => each.query)).deepEqual([
      `sum(cost_usd) {cwd=="/work/p"} ${DAY}`,
      `sum(cost_usd) {cwd="/work/p/*"} ${DAY}`,
      `sum(cost_usd)  ${DAY}`,
    ]);
    should(queries.every(each => each.timeZone === 'America/Los_Angeles')).be.true();
  });

  it('should read nothing for a scope with no limit', async () => {
    // Arrange
    const { spend, queries } = adapter({});

    // Act
    const spent = await spend.spent({ machine: false, projects: [] });

    // Assert
    should(spent).deepEqual({
      machineMicros: undefined,
      byProjectMicros: new Map(),
      unread: { machine: false, projects: new Set() },
    });
    should(queries).deepEqual([]);
  });

  it('should count a project with no folder as nothing spent, without asking', async () => {
    // Arrange
    const { spend, queries } = adapter({});

    // Act
    const spent = await spend.spent({ machine: false, projects: [Q] });

    // Assert
    should(spent.byProjectMicros.get(Q)).equal(0);
    should(queries).deepEqual([]);
  });

  it('should count no sessions as nothing, and an answer that is not a total as nothing', async () => {
    // Arrange
    const { spend } = adapter(
      {
        [`sum(cost_usd) {cwd=="/w"} ${DAY}`]: nothing,
        [`sum(cost_usd) {cwd="/w/*"} ${DAY}`]: nothing,
        [`sum(cost_usd) {cwd=="/x"} ${DAY}`]: { kind: 'raw', results: [] },
        [`sum(cost_usd) {cwd="/x/*"} ${DAY}`]: { kind: 'raw', results: [] },
      },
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
    const spendWith = (answer: unknown) => adapter({ [`sum(cost_usd)  ${DAY}`]: answer }).spend;

    // Act
    const spent = await spendWith(total(null, 2_000_000)).spent({ machine: true, projects: [] });
    const none = await spendWith(total(null)).spent({ machine: true, projects: [] });

    // Assert
    should(spent.machineMicros).equal(2_000_000);
    should(none.machineMicros).equal(0);
  });

  it('should quote a folder with spaces and quotes in it as one value', async () => {
    // Arrange
    const { spend, queries } = adapter(
      {
        [`sum(cost_usd) {cwd=="/my \\"work\\"/p q"} ${DAY}`]: nothing,
        [`sum(cost_usd) {cwd="/my \\"work\\"/p q/*"} ${DAY}`]: nothing,
      },
      { [P]: '/my "work"/p q' },
    );

    // Act
    await spend.spent({ machine: false, projects: [P] });

    // Assert
    should(queries.map(each => each.query)).deepEqual([
      `sum(cost_usd) {cwd=="/my \\"work\\"/p q"} ${DAY}`,
      `sum(cost_usd) {cwd="/my \\"work\\"/p q/*"} ${DAY}`,
    ]);
  });

  it('should ask for the folder itself by a literal match and what is under it by `<folder>/`, so a sibling is never reached', async () => {
    // Arrange: neither query can name /work/project2
    const { spend, queries } = adapter(
      {
        [`sum(cost_usd) {cwd=="/work/p"} ${DAY}`]: total(1_000_000),
        [`sum(cost_usd) {cwd="/work/p/*"} ${DAY}`]: total(2_000_000),
      },
      { [P]: '/work/p/' },
    );

    // Act: a trailing slash is the same folder
    const spent = await spend.spent({ machine: false, projects: [P] });

    // Assert
    should(spent.byProjectMicros.get(P)).equal(3_000_000);
    should(queries.map(each => each.query)).deepEqual([
      `sum(cost_usd) {cwd=="/work/p"} ${DAY}`,
      `sum(cost_usd) {cwd="/work/p/*"} ${DAY}`,
    ]);
  });

  it('should read the root folder as the folder and everything below it', async () => {
    // Arrange
    const { spend } = adapter(
      {
        [`sum(cost_usd) {cwd=="/"} ${DAY}`]: total(1_000_000),
        [`sum(cost_usd) {cwd="/*"} ${DAY}`]: total(2_000_000),
      },
      { [P]: '/' },
    );

    // Act
    const spent = await spend.spent({ machine: false, projects: [P] });

    // Assert
    should(spent.byProjectMicros.get(P)).equal(3_000_000);
  });

  it('should read a * or ? in a folder name as the letter it is, picking the rows under it here', async () => {
    // Arrange: `/work/q*/*` also reaches /work/qa/x ($4); only $3 is under /work/q*. /work/r? likewise ($8 is /work/rx/y)
    const { spend } = adapter(
      {
        [`sum(cost_usd) {cwd=="/work/q*"} ${DAY}`]: total(1_000_000),
        [`sum(cost_usd) by (cwd) {cwd="/work/q*/*"} ${DAY}`]: byCwd([
          ['/work/q*/sub', 3_000_000],
          ['/work/qa/x', 4_000_000],
        ]),
        [`sum(cost_usd) {cwd=="/work/r?"} ${DAY}`]: nothing,
        [`sum(cost_usd) by (cwd) {cwd="/work/r?/*"} ${DAY}`]: byCwd([
          ['/work/r?/a', 1_000_000],
          ['/work/rx/y', 8_000_000],
        ]),
      },
      { [P]: '/work/q*', [Q]: '/work/r?' },
    );

    // Act
    const spent = await spend.spent({ machine: false, projects: [P, Q] });

    // Assert
    should(spent.byProjectMicros.get(P)).equal(4_000_000);
    should(spent.byProjectMicros.get(Q)).equal(1_000_000);
  });

  it('should add whole micros, so three tenths are exactly three tenths', async () => {
    // Arrange: 0.1 + 0.1 + 0.1 is 0.30000000000000004 as floats
    const { spend } = adapter(
      {
        [`sum(cost_usd) {cwd=="/work/p"} ${DAY}`]: total(100_000),
        [`sum(cost_usd) {cwd="/work/p/*"} ${DAY}`]: total(200_000),
      },
      { [P]: '/work/p' },
    );

    // Act
    const spent = await spend.spent({ machine: false, projects: [P] });

    // Assert
    should(spent.byProjectMicros.get(P)).equal(300_000);
  });
});

describe('a scope that cannot be read', () => {
  it('should be named unread and cost the other scopes nothing: the machine limit survives a project read error', async () => {
    // Arrange: the project's below-folder read is refused, the machine's and the other project's are answered
    const { spend } = adapter(
      {
        [`sum(cost_usd) {cwd=="/work/p"} ${DAY}`]: total(1_000_000),
        [`sum(cost_usd) {cwd=="/work/q"} ${DAY}`]: total(5_000_000),
        [`sum(cost_usd) {cwd="/work/q/*"} ${DAY}`]: total(6_000_000),
        [`sum(cost_usd)  ${DAY}`]: total(20_000_000),
      },
      { [P]: '/work/p', [Q]: '/work/q' },
    );

    // Act
    const spent = await spend.spent({ machine: true, projects: [P, Q] });

    // Assert
    should(spent.machineMicros).equal(20_000_000);
    should(spent.byProjectMicros.has(P)).be.false();
    should(spent.byProjectMicros.get(Q)).equal(11_000_000);
    should(spent.unread).deepEqual({ machine: false, projects: new Set([P]) });
  });

  it('should leave the machine unread without losing the projects, and a failed folder lookup is the project unread', async () => {
    // Arrange: the machine query is refused
    const { spend } = adapter(
      {
        [`sum(cost_usd) {cwd=="/work/p"} ${DAY}`]: total(1_000_000),
        [`sum(cost_usd) {cwd="/work/p/*"} ${DAY}`]: total(1_000_000),
      },
      { [P]: '/work/p' },
    );

    // Act
    const spent = await spend.spent({ machine: true, projects: [P, 'broken' as BoardProjectId] });

    // Assert
    should(spent.machineMicros).be.undefined();
    should(spent.byProjectMicros.get(P)).equal(2_000_000);
    should(spent.unread).deepEqual({ machine: true, projects: new Set(['broken']) });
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

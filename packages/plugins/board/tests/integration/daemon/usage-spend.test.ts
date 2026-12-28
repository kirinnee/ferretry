/** What was spent today, asked of Usage as one typed question per scope (Work wiring E5). Unknown is never zero. */
import { describe, it } from 'bun:test';
import should from 'should';
import type { SpentToday, SpentTodayRequest } from '@ferretry/plugin-usage/contract';
import { type BoardProjectId, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import { UsageSpend } from '../../../daemon/adapters/usage-spend.ts';

const P = 'p1' as BoardProjectId;
const Q = 'q1' as BoardProjectId;
const ZONE = 'America/Los_Angeles';

/** An adapter whose Usage answers by the folders asked (`'*'` is the machine); a folder it has no answer for throws. */
const adapter = (
  answers: Readonly<Record<string, SpentToday | 'throws'>>,
  folders: Record<string, string | undefined | 'throws'> = {},
) => {
  const asked: SpentTodayRequest[] = [];
  const spend = new UsageSpend({
    usage: {
      spentToday: async request => {
        asked.push(request);
        const answer = answers[request.folders?.join(',') ?? '*'];
        if (answer === undefined || answer === 'throws') throw new Error('Usage refused');
        return answer;
      },
    },
    folderOf: async project => {
      const folder = folders[project];
      if (folder === 'throws') throw new Error('the project list is down');
      return folder;
    },
    zone: ZONE,
  });
  return { spend, asked };
};

describe('what was spent today', () => {
  it('should ask once for the machine and once for a project by its folder, in the owner zone', async () => {
    const { spend, asked } = adapter(
      { '/work/p': { micros: 7_000_000, unpriced: 0 }, '*': { micros: 12_500_000, unpriced: 2 } },
      { [P]: '/work/p' },
    );

    const spent = await spend.spent({ machine: true, projects: [P] });

    should(spent.byProjectMicros.get(P)).equal(7_000_000);
    should(spent.machineMicros).equal(12_500_000);
    should(spent.unread).deepEqual({ machine: false, projects: new Set() });
    should(asked).deepEqual([{ folders: ['/work/p'], tz: ZONE }, { tz: ZONE }]);
  });

  it('should count the most a cost can be, and name the ferrets nobody can price, each in its own scope', async () => {
    const { spend } = adapter(
      {
        '/work/p': { micros: 1, unpriced: 0, highestMicros: 9, uncertain: 1 },
        '/work/q': { micros: 5, unpriced: 0 },
        '*': { micros: 6, unpriced: 2, noPrice: [{ session: 'amber', model: 'invented-1' }, { session: 'birch' }] },
      },
      { [P]: '/work/p', [Q]: '/work/q' },
    );

    const spent = await spend.spent({ machine: true, projects: [P, Q] });

    should([spent.byProjectMicros.get(P), spent.byProjectMicros.get(Q), spent.machineMicros]).deepEqual([9, 5, 6]);
    should(spent.doubt).deepEqual({
      machine: { noPrice: 2, named: [{ ferret: 'amber', model: 'invented-1' }, { ferret: 'birch' }], uncertain: 0 },
      projects: new Map([[P, { noPrice: 0, named: [], uncertain: 1 }]]),
    });
  });

  it('should carry that prices are all that is missing, in its own scope', async () => {
    const noPrice = [{ session: 'amber', model: 'invented-1' }];
    const { spend } = adapter(
      {
        '/work/p': { micros: 1, unpriced: 1, noPrice, onlyPricesMissing: true },
        '*': { micros: 6, unpriced: 2, noPrice: [...noPrice, { session: 'birch' }] },
      },
      { [P]: '/work/p' },
    );

    const { doubt } = await spend.spent({ machine: true, projects: [P] });

    should(doubt?.projects.get(P)?.onlyPricesMissing).equal(true);
    should(doubt?.machine).not.have.property('onlyPricesMissing');
  });

  it('should ask Usage nothing for a scope with no limit', async () => {
    const { spend, asked } = adapter({});

    const spent = await spend.spent({ machine: false, projects: [] });

    should(asked).deepEqual([]);
    should(spent.machineMicros).equal(undefined);
    should(spent.unread).deepEqual({ machine: false, projects: new Set() });
  });

  it('should keep a real zero as zero: a folder nobody worked in today spent nothing', async () => {
    const { spend } = adapter({ '/work/p': { micros: 0, unpriced: 0 } }, { [P]: '/work/p' });

    const spent = await spend.spent({ machine: false, projects: [P] });

    should(spent.byProjectMicros.get(P)).equal(0);
    should(spent.unread?.projects.has(P)).equal(false);
  });

  it('should read zero ONLY for the unfiled board, which has no folder, and never ask for it', async () => {
    const { spend, asked } = adapter({});

    const spent = await spend.spent({ machine: false, projects: [UNFILED_PROJECT_ID as BoardProjectId] });

    should(spent.byProjectMicros.get(UNFILED_PROJECT_ID)).equal(0);
    should(asked).deepEqual([]);
  });
});

describe('what cannot be read is unread, never zero', () => {
  it('should mark a project with no folder from the lookup as unread', async () => {
    const { spend, asked } = adapter({}, { [P]: undefined });

    const spent = await spend.spent({ machine: false, projects: [P] });

    should(spent.byProjectMicros.has(P)).equal(false);
    should(spent.unread?.projects).deepEqual(new Set([P]));
    should(asked).deepEqual([]);
  });

  it('should mark a project unread when the folder lookup throws, and read the other projects and the machine', async () => {
    const { spend } = adapter(
      { '/work/q': { micros: 40, unpriced: 0 }, '*': { micros: 90, unpriced: 0 } },
      { [P]: 'throws', [Q]: '/work/q' },
    );

    const spent = await spend.spent({ machine: true, projects: [P, Q] });

    should(spent.unread?.projects).deepEqual(new Set([P]));
    should(spent.byProjectMicros.get(Q)).equal(40);
    should(spent.machineMicros).equal(90);
  });

  it('should mark a project unread when Usage says unknown, and the machine on its own', async () => {
    const { spend } = adapter(
      { '/work/p': { unknown: 'more than 64 folders were named' }, '*': { micros: 90, unpriced: 0 } },
      { [P]: '/work/p' },
    );

    const spent = await spend.spent({ machine: true, projects: [P] });

    should(spent.unread).deepEqual({ machine: false, projects: new Set([P]) });
    should(spent.machineMicros).equal(90);
  });

  it('should mark the machine unread when Usage says unknown or throws, and keep the projects', async () => {
    const unknown = adapter({ '*': { unknown: 'no zone' }, '/work/p': { micros: 5, unpriced: 0 } }, { [P]: '/work/p' });
    const throws = adapter({ '*': 'throws', '/work/p': { micros: 5, unpriced: 0 } }, { [P]: '/work/p' });

    const first = await unknown.spend.spent({ machine: true, projects: [P] });
    const second = await throws.spend.spent({ machine: true, projects: [P] });

    for (const spent of [first, second]) {
      should(spent.unread).deepEqual({ machine: true, projects: new Set() });
      should(spent.machineMicros).equal(undefined);
      should(spent.byProjectMicros.get(P)).equal(5);
    }
  });
});

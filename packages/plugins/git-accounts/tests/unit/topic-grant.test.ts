/** The owner's merge grant per topic (D18): every condition, and every doubt falling to his question. */
import { describe, expect, test } from 'bun:test';
import type { GrantTask, MergeGrantFacts } from '../../daemon/lib/merge-grant/port.ts';
import { type GrantRequest, prUrlOf } from '../../daemon/lib/merge-grant/review-proof.ts';
import { topicAsks, topicGrant } from '../../daemon/lib/merge-grant/topic-grant.ts';

const HEAD = 'a'.repeat(40);
const REQUEST: GrantRequest = { ferret: 'lead-1', repo: 'acme/app', number: 12, headSha: HEAD };
const URL = prUrlOf('acme/app', 12);
const task = (id: string, extra: Partial<GrantTask> = {}): GrantTask => ({
  id,
  prs: [URL],
  topic: 'A1',
  holders: ['lead-1'],
  parent: undefined,
  ...extra,
});

interface World {
  unit?: string[];
  unreadable?: boolean;
  noBoard?: boolean;
  tasks?: GrantTask[];
  autonomy?: Record<string, 'own' | 'ask' | undefined>;
  /** Ferrets whose Topics are off; `'throws'`: the switch cannot be read. */
  topicsOff?: string[] | 'throws';
}

const facts = (world: World = {}): MergeGrantFacts => {
  const tasks = world.tasks ?? [task('F1')];
  return {
    gate: async () =>
      world.noBoard === true
        ? undefined
        : {
            unit: world.unit ?? tasks.map(each => each.id),
            linking: world.unit ?? tasks.map(each => each.id),
            unreadable: world.unreadable === true,
          },
    task: async id => tasks.find(each => each.id === id),
    autonomy: async topic => (world.autonomy ?? { A1: 'own' })[topic],
    topicsOn: async ferret => {
      if (world.topicsOff === 'throws') throw new Error('switch unreadable');
      return !(world.topicsOff ?? []).includes(ferret);
    },
    // The judge is proof, not consent (review-proof.test.ts): it never changes a grant.
    judgePassed: async () => false,
  };
};
const why = async (world: World): Promise<string> => {
  const grant = await topicGrant(facts(world), REQUEST);
  return grant.granted ? 'GRANTED' : grant.why;
};

describe('Topics off for the ferret that wants to merge', () => {
  test('own + on is granted; own + off is not (and the stored own is untouched); unreadable is not', async () => {
    expect(await why({})).toBe('GRANTED');
    expect(await why({ topicsOff: ['lead-1'] })).toBe('Topics is off for you: the topic grant does not hold');
    expect(await why({ topicsOff: 'throws' })).not.toBe('GRANTED');
  });

  test('another holder with Topics off does not stop the merging lead who has them on', async () => {
    const tasks = [task('F2', { holders: ['helper-1'], parent: 'F1' }), task('F1', { prs: [] })];
    expect(await why({ tasks, unit: ['F2'], topicsOff: ['helper-1'] })).toBe('GRANTED');
  });
});

describe('a topic grant covers a pull request only when all of it holds', () => {
  test('a granted topic, held by the lead, whatever the judge has said', async () => {
    expect(await topicGrant(facts(), REQUEST)).toEqual({ granted: true, tasks: ['F1'], topics: ['A1'] });
  });

  test('the address is matched whatever case GitHub or the ferret wrote the repository in', async () => {
    expect(await why({ tasks: [task('F1', { prs: ['https://github.com/ACME/App/pull/12'] })] })).toBe('GRANTED');
  });

  test('the lead may hold the task above: a helper does the work', async () => {
    const tasks = [task('F2', { holders: ['helper-1'], parent: 'F1' }), task('F1', { prs: [] })];
    expect(await why({ tasks, unit: ['F2'] })).toBe('GRANTED');
  });

  test('a lead that holds neither is asked for', async () => {
    const other = { holders: ['someone'] };
    expect(await why({ tasks: [task('F1', other)] })).toContain('you hold neither F1');
    const tasks = [task('F2', { ...other, parent: 'F9' })];
    expect(await why({ tasks })).toContain('you hold neither F2');
  });

  test('a topic he has not let run on its own, or no topic at all', async () => {
    for (const autonomy of [{ A1: 'ask' as const }, { A1: undefined }, {}])
      expect(await why({ autonomy })).toContain('has not let F1’s topic run on its own');
    expect(await why({ tasks: [task('F1', { topic: undefined })] })).toBe('F1 is on no topic');
  });

  test('ONE ungranted task linking the pull request is enough to ask', async () => {
    const tasks = [task('F1'), task('F2', { topic: 'A2' })];
    expect(await why({ tasks, autonomy: { A1: 'own', A2: 'ask' } })).toContain('F2’s topic');
  });

  test('a task riding the unit without linking the pull request is not asked about', async () => {
    const tasks = [task('F1'), task('F3', { prs: [], topic: undefined })];
    expect(await why({ tasks })).toBe('GRANTED');
  });

  test('no board, an unreadable task, an unknown task or no linking task is no grant', async () => {
    expect(await why({ noBoard: true })).toContain('no board');
    expect(await why({ unreadable: true })).toContain('cannot be read');
    expect(await why({ unit: ['F7'] })).toBe('F7 cannot be read');
    expect(await why({ tasks: [] })).toContain('no open task');
    expect(await why({ tasks: [task('F1', { prs: ['not a pr', prUrlOf('acme/app', 13)] })] })).toContain(
      'no open task',
    );
  });

  test('a read that fails is no grant, never a rejection', async () => {
    const broken: MergeGrantFacts = {
      ...facts(),
      autonomy: async () => {
        throw new Error('asks down');
      },
    };
    expect(await topicGrant(broken, REQUEST)).toMatchObject({ granted: false });
  });
});

describe('the owner’s "Ask me first" is the only word that keeps a merge from the lead', () => {
  const asks = async (world: World) => await topicAsks(facts(world), REQUEST);

  test('a topic that says ask asks; own, no word, no topic, no task and no board are nothing written', async () => {
    expect(await asks({ autonomy: { A1: 'ask' } })).toBe('the owner said "Ask me first" on F1’s topic');
    for (const autonomy of [{ A1: 'own' as const }, { A1: undefined }, {}])
      expect(await asks({ autonomy })).toBeUndefined();
    expect(await asks({ tasks: [task('F1', { topic: undefined })] })).toBeUndefined();
    expect(await asks({ tasks: [] })).toBeUndefined();
    expect(await asks({ noBoard: true })).toBeUndefined();
  });

  test('ONE topic that says ask among several is enough', async () => {
    const tasks = [task('F1'), task('F2', { topic: 'A2' })];
    expect(await asks({ tasks, autonomy: { A1: 'own', A2: 'ask' } })).toContain('F2’s topic');
  });

  test('a task that cannot be read, or a read that fails, asks; Topics off for the ferret says nothing', async () => {
    expect(await asks({ unreadable: true })).toContain('cannot be read');
    expect(await asks({ unit: ['F7'] })).toBe('F7 cannot be read');
    expect(await asks({ topicsOff: 'throws' })).toBe('the board or the topic could not be read');
    expect(await asks({ autonomy: { A1: 'ask' }, topicsOff: ['lead-1'] })).toBeUndefined();
    const broken: MergeGrantFacts = {
      ...facts(),
      autonomy: async () => {
        throw new Error('asks down');
      },
    };
    expect(await topicAsks(broken, REQUEST)).toBe('the board or the topic could not be read');
  });
});

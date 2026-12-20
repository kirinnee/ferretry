/** The owner's merge grant per topic (D18): every condition, and every doubt falling to his question. */
import { describe, expect, test } from 'bun:test';
import type { GrantTask, MergeGrantFacts } from '../../daemon/lib/merge-grant/port.ts';
import { type GrantRequest, prUrlOf, topicGrant } from '../../daemon/lib/merge-grant/topic-grant.ts';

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
  passed?: string[];
}

const facts = (world: World = {}): MergeGrantFacts => {
  const tasks = world.tasks ?? [task('F1')];
  return {
    gate: async () =>
      world.noBoard === true
        ? undefined
        : { unit: world.unit ?? tasks.map(each => each.id), unreadable: world.unreadable === true },
    task: async id => tasks.find(each => each.id === id),
    autonomy: async topic => (world.autonomy ?? { A1: 'own' })[topic],
    judgePassed: async (id, head) => head === HEAD && (world.passed ?? tasks.map(each => each.id)).includes(id),
  };
};
const why = async (world: World): Promise<string> => {
  const grant = await topicGrant(facts(world), REQUEST);
  return grant.granted ? 'GRANTED' : grant.why;
};

describe('a topic grant covers a pull request only when all of it holds', () => {
  test('a granted topic, held by the lead, passed by the judge on this head', async () => {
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

  test('every linking task must have passed on exactly this head', async () => {
    expect(await why({ passed: [] })).toContain('rounds have not passed F1');
    expect((await topicGrant(facts(), { ...REQUEST, headSha: 'b'.repeat(40) })).granted).toBe(false);
    expect(await why({ tasks: [task('F1'), task('F2')], passed: ['F1'] })).toContain('passed F2');
  });

  test('a task riding the unit without linking the pull request is not asked about', async () => {
    const tasks = [task('F1'), task('F3', { prs: [], topic: undefined })];
    expect(await why({ tasks, passed: ['F1'] })).toBe('GRANTED');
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

import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { type UnreviewedItem, UnreviewedAsks } from '../../../daemon/adapters/unreviewed-asks.ts';
import { type UnreviewedNeeds, unreviewedWiring } from '../../../daemon/unreviewed-wiring.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

/**
 * TOPICS OFF: WHERE THE BOARD'S OTHER QUESTIONS STAND (docs/board.md "Topics off"). Work nobody looked at and something built before the task
 * is at work both choose their topic through `topicOf`: with topics off it answers none, and the item is raised.
 */
const TOPIC = { ferret: 'lead', id: 'A7' } as const;
const job = (topic?: typeof TOPIC) => workTask({ stage: 'built', triage: triage(), ...(topic && { topic }) });

const wiringWith = (standingTopic: (() => Promise<string>) | undefined) =>
  unreviewedWiring({
    asks: { ...(standingTopic === undefined ? {} : { standingTopic }) },
    projectName: async () => 'Garden',
    ports: { store: {}, clock: { now: () => '' } },
    roundRoles: () => [],
  } as unknown as UnreviewedNeeds);

const item = (topic: string | undefined): UnreviewedItem => ({
  task: { id: 'F1' as TaskId, title: 'Mend the gate', owner: 'f-nova' as never },
  topic,
  about: 'Built, not reviewed',
  premise: 'It is built.',
  context: '',
  whereWeAre: 'It waits.',
  presses: [{ id: 'got-it', label: 'Got it', detail: '' }],
  recommended: 'got-it',
  why: 'It only wants to be read.',
  after: 'It goes away.',
});

describe('the topic of an item about finished work', () => {
  it('should be the task’s own, whether topics are on or off', async () => {
    should(await wiringWith(async () => 'A900').topicOf(job(TOPIC))).equal('A7');
    should(await wiringWith(undefined).topicOf(job(TOPIC))).equal('A7');
  });

  it('should be the project’s approvals topic for a task on none, and none at all while topics are off', async () => {
    should(await wiringWith(async () => 'A900').topicOf(job())).equal('A900');
    should(await wiringWith(undefined).topicOf(job())).equal(undefined);
  });

  it('should still refuse when topics are on and the approvals topic cannot be made', async () => {
    const down = wiringWith(async () => await Promise.reject(new Error('Asks is down')));
    await should(down.topicOf(job())).be.rejectedWith('no topic could be made to ask on');
  });

  it('should be left out of the item when there is none, never sent empty', async () => {
    const raised: Record<string, unknown>[] = [];
    const whose: unknown[] = [];
    const asks = new UnreviewedAsks({
      raiseAgenda: async (input: { agenda: Record<string, unknown> }, _meta: unknown, ferret: unknown) => {
        raised.push(input.agenda);
        whose.push(ferret);
        return 'A9';
      },
    } as never);
    await asks.raise('no-review:F1:v1', item(undefined));
    await asks.raise('no-review:F1:v2', item('A7'));
    should(raised.map(agenda => ('topic' in agenda ? agenda.topic : 'left out'))).deepEqual(['left out', 'A7']);
    // It is in the chat of the task's lead; a task a person holds has none.
    await asks.raise('no-review:F1:v3', {
      ...item('A7'),
      task: { ...item('A7').task, owner: 'device:phone' as never },
    });
    should(whose).deepEqual(['f-nova', 'f-nova', undefined]);
  });
});

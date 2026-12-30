/** Joining tasks never makes the owner's word on a topic wider: whose plans came to them still come to them (docs/board.md § Joining tasks). */
import { describe, expect, test } from 'bun:test';
import { requiredSections, type Task, type TaskId, triageDepth, type WorkBlock } from '../../../contract/index.ts';
import { boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const F1 = 'F1' as TaskId;
const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const topic = (id: string) => ({ ferret: 'lead', id }) as const;
const record = triage();
const PLAN = [
  '# Spec',
  ...requiredSections('make', triageDepth(record)).flatMap(name => [
    `## ${name}`,
    name === 'Decisions' ? '- keep it as it is [rule]' : 'said',
    '',
  ]),
  '## Fits with the open work',
  '- nothing fits: these are about other things',
  '',
].join('\n');
const TOPICS = {
  A7: { autonomy: 'own' as const, pinned: [] },
  A8: { autonomy: 'ask' as const, saidAsk: true as const, pinned: [] },
  A9: { autonomy: undefined, pinned: [] },
};
/** A task a ferret had the idea for, at its plan. */
const at = (id: string, work: Partial<WorkBlock>, over: Partial<Task> = {}): Task =>
  boardTask({
    id: id as TaskId,
    askedBy: 'agent',
    work: { kind: 'make', stage: 'spec', triage: record, ...work },
    ...over,
  });

describe('the plan of a task that others were joined into', () => {
  test('goes on by itself where the topic says so; comes to the owner when the owner said "Ask me first" where one that came lay, and says why', async () => {
    const written = async (joinedAsks?: () => Promise<boolean>) => {
      const world = workWorld([at('F1', { topic: topic('A7') })], {
        topics: TOPICS,
        ...(joinedAsks === undefined ? {} : { joinedAsks }),
      });
      const { approval } = await world.spec.write(F1, { markdown: PLAN }, LEAD);
      return approval;
    };
    expect((await written()).state).toBe('approved');
    expect((await written(async () => false)).state).toBe('approved');
    const asked = await written(async () => true);
    expect(asked).toMatchObject({ state: 'waiting-owner', approver: 'owner' });
    expect(asked.reasons).toEqual([
      expect.objectContaining({
        code: 'joined-asks',
        text: 'a task was joined into it whose plans come to the owner: so this one comes to them too',
      }),
    ]);
    // Nobody can read the joins: it waits, and nobody is asked for that.
    expect((await written(async () => await Promise.reject(new Error('busy')))).state).toBe('waiting-lead');
  });

  test('its design is judged by the same word', async () => {
    const judged = async (joinedAsks: boolean) => {
      const world = workWorld([at('F1', { topic: topic('A7') })], {
        topics: TOPICS,
        joinedAsks: async () => joinedAsks,
      });
      const texts = (async function* () {
        yield 'Four beds.';
      })();
      return await world.spec.judgeDesign(world.store.cards.get(F1) as Task, texts, false);
    };
    expect((await judged(false)).approver).toBe('none');
    const asks = await judged(true);
    expect([asks.approver, asks.reasons.map(reason => reason.text)]).toEqual([
      'owner',
      ['a task was joined into it whose plans come to the owner: so this one comes to them too'],
    ]);
  });

  test('which word goes along: "Ask me first" from another topic, none within one topic, and none where the owner said nothing', async () => {
    const tasks = [
      at('F1', { topic: topic('A7') }),
      at('F2', { topic: topic('A8') }),
      at('F3', { topic: topic('A8') }),
      at('F4', {}, { parent: { id: 'F3' as TaskId } }),
      at('F5', { topic: topic('A9') }),
      at('F6', {}),
    ];
    const world = workWorld(tasks, { topics: TOPICS });
    const come = async (old: string, into: string) =>
      await world.spec.plansCome(
        world.store.cards.get(old as TaskId) as Task,
        world.store.cards.get(into as TaskId) as Task,
      );
    expect([
      await come('F1', 'F2'),
      await come('F2', 'F3'),
      await come('F2', 'F4'),
      await come('F2', 'F1'),
      await come('F5', 'F1'),
      await come('F6', 'F1'),
    ]).toEqual([false, false, false, true, false, false]);
    const before = workWorld(tasks, { topics: TOPICS, joinedAsks: async () => true });
    // One that asked because of an earlier join takes that along.
    expect(await before.spec.plansCome(tasks[1] as Task, tasks[2] as Task)).toBe(true);
  });
});

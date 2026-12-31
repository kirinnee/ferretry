/**
 * What a ferret is told the moment its plan is taken with no word of the owner's: "the task is at work" alone was read as "build it
 * yourself", also where a loop was decided. The answer names the step then, in the words the owner's yes gives a lead.
 */
import { describe, expect, test } from 'bun:test';
import { requiredSections, type Task, type TaskId, triageDepth } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import type { BoardCaller } from '../../../daemon/lib/board/index.ts';
import { roundsByHand } from '../../../daemon/lib/work/rounds-by-hand.ts';
import { specWiring } from '../../../daemon/spec-wiring.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { doorTo } from '../../support/old-item.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const F1 = 'F1' as TaskId;
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const record = triage();

const plan = (check = '- run: bun test (proves G1)'): string => {
  const said: Readonly<Record<string, string>> = {
    'Done when': '- G1: the badge is green',
    'Built check': check,
    'Fits with the open work': 'nothing fits: no other open task',
    Decisions: '- as it was [rule]',
  };
  return [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [`## ${name}`, said[name] ?? 'said', '']),
  ].join('\n');
};

interface Case {
  readonly loop?: LoopDecision['loop'];
  readonly rounds?: boolean;
  readonly dispatching?: boolean;
  /** `'fails'`: whether one can run cannot be read. */
  readonly noRounds?: boolean | 'fails';
  readonly markdown?: string;
  readonly autonomy?: 'own' | 'ask';
}

/** The answer to `fy task spec` for a plan that needs no yes (its topic runs on its own), unless told otherwise. */
const written = async (input: Case, caller: BoardCaller = LEAD, over: Partial<Task> = {}) => {
  const world = workWorld([
    boardTask({
      askedBy: 'agent',
      assignee: 'lead',
      work: { kind: 'make', stage: 'spec', triage: record, topic: { ferret: 'lead', id: 'A7' } },
      ...over,
    }),
  ]);
  const loops = new MemoryLoopDecisions('on');
  if (input.loop !== undefined) loops.rows.set('F1', { loop: input.loop, why: 'easy to see', by: 'ferret', at: NOW });
  const wiring = specWiring({
    tell: undefined,
    lines: { judge: async () => 'tell' },
    dispatching: () => input.dispatching === true,
    rounds: { inUse: () => input.rounds !== false, repositoryOf: async () => 'pebble/garden' },
    noRounds: async () => {
      if (input.noRounds === 'fails') throw new Error('git is slow');
      return input.noRounds === true;
    },
    ports: {
      store: world.store,
      clock: world.ports.clock,
      names: world.ports.names,
      machineId: world.ports.machineId,
      serial: world.ports.serial,
      valid: (task: never) => task,
      actorOf: async () => ({ kind: 'owner' }) as never,
      reviews: world.reviews,
      loops,
    } as never,
    host: world.board,
    door: doorTo({ raiseAgenda: async () => 'A9' as never }),
    asks: {
      find: async () => ({ rows: [] }) as never,
      show: async () => undefined,
      close: async () => undefined,
      closeIfRevision: async () => ({ consumed: false }),
      topicFields: async () => ({ autonomy: input.autonomy ?? 'own', pinned: [] }) as never,
    },
  });
  return { wiring, answer: await wiring.service.write(F1, { markdown: input.markdown ?? plan() }, caller) };
};

describe('the answer to a plan that was taken at once', () => {
  test('names the rounds when a loop was decided, in the words the yes of the owner gives', async () => {
    const { answer } = await written({ loop: 'yes' });

    expect(answer.approval.state).toBe('approved');
    expect(answer.card.work.stage).toBe('work');
    expect(answer.next).toBe(`Now ${roundsByHand({ id: F1 })}`);
    expect(answer.next).toContain('fy round start F1 --folder');
  });

  test('says nothing more when no loop was decided, none can run, the Board starts it, or the merge builds it', async () => {
    const quiet: readonly Case[] = [
      { loop: 'no' },
      {},
      { loop: 'yes', noRounds: true },
      { loop: 'yes', noRounds: 'fails' },
      { loop: 'yes', rounds: false },
      { loop: 'yes', dispatching: true },
      { loop: 'yes', markdown: plan('merged green') },
    ];
    for (const input of quiet) {
      const { answer } = await written(input);
      expect(answer.approval.state).toBe('approved');
      expect(answer.next).toBeUndefined();
    }
  });

  test('says nothing more to the owner, nor while the plan waits for a yes', async () => {
    expect((await written({ loop: 'yes' }, { kind: 'owner' })).answer.next).toBeUndefined();
    const waiting = (await written({ loop: 'yes', autonomy: 'ask' })).answer;
    expect(waiting.approval.state).not.toBe('approved');
    // Of no rounds: only that the question is up, once.
    expect(waiting.next).toStartWith('You decide who says yes: say yes yourself (fy task approve F1)');
    expect(waiting.next).not.toContain('round');
  });
});

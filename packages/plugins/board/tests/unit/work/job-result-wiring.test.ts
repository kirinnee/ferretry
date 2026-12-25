import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import { type ResultNeeds, resultWiring } from '../../../daemon/job-result-wiring.ts';
import type { NoRoundsWhy, ReviewStanding } from '../../../daemon/lib/work/review-gate.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

/**
 * The result item of a tiny job where the OWNER asked for a loop and none could run: the wiring joins the owner's word (`ownerAskedLoop`) with
 * the reason the gate knows (`standing.noRounds`), and the item says so instead of only "Finished without a loop.".
 */
const T = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const FERRET = { kind: 'ferret', name: 'Nova', ferret: 'nova' } as const;
const staged = (to: string, minute: number) =>
  ({ type: 'staged', from: null, to, reason: null, lane: null, at: T(minute), actor: FERRET, seq: minute }) as never;
const ID = 'F1' as TaskId;
const JOB: Task = workTask(
  { stage: 'built', triage: triage({ size: 'tiny' }) },
  {
    id: ID,
    title: 'Fix the typing mistake',
    owner: 'nova',
    assignee: null,
    parent: null,
    askedBy: 'person',
    createdAt: T(0),
    history: [
      { type: 'triaged', at: T(0), actor: FERRET, seq: 0 } as never,
      staged('work', 1),
      staged('built', 3),
    ] as never,
  },
);

const raised = async (
  asked: boolean | undefined,
  standing: ReviewStanding,
): Promise<readonly { why?: string; premise: string }[]> => {
  const items: { premise: string }[] = [];
  const wiring = resultWiring({
    store: { get: async () => JOB, workAt: async () => [JOB] },
    now: () => Date.parse(T(30)),
    standing: async () => standing,
    ...(asked === undefined ? {} : { ownerAskedLoop: async () => asked }),
    ferrets: { get: async () => undefined },
    tail: async () => [],
    find: { find: async () => ({ rows: [], nextCursor: null }), readAgenda: async () => undefined },
    asks: {
      state: async () => 'none',
      raise: async (_entry: string, item: { premise: string }) => void items.push(item),
    },
    topicOf: async () => 'A7',
    tell: async () => undefined,
    warn: () => undefined,
  } as unknown as ResultNeeds);
  wiring.moved(ID);
  await wiring.tidy();
  return items;
};

const none = (noRounds?: NoRoundsWhy): ReviewStanding =>
  noRounds === undefined ? { kind: 'none' } : { kind: 'none', noRounds };

describe('the result item of a tiny job', () => {
  it('should say why no loop could run when the owner asked for one', async () => {
    const [item] = await raised(true, none('no-git'));
    should(item?.premise).equal('You asked for a loop. None could run: the folder has no git.');
    const [one] = await raised(true, none('one-runtime'));
    should(one?.premise).equal('You asked for a loop. None could run: this computer has only one runtime.');
  });

  it('should say only that it finished without a loop when he did not ask, when it is not known why, or when nobody decides that here', async () => {
    for (const [asked, standing] of [
      [false, none('no-git')],
      [true, none()],
      [true, { kind: 'off' } as ReviewStanding],
      [undefined, none('no-git')],
    ] as const) {
      const [item] = await raised(asked, standing);
      should(item?.premise).equal('Finished without a loop.');
    }
  });
});

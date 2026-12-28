import { describe, expect, test } from 'bun:test';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { questionRoutes, type QuestionReads } from '../../../daemon/lib/routes/question-routes.ts';

/** A hundred open items on the machine: the route reads them a few at a time, never all in the same moment (made-up rows throughout). */
const ROWS = 100;
const world = () => {
  let now = 0;
  let most = 0;
  const hold = async <Answer>(answer: Answer): Promise<Answer> => {
    now += 1;
    most = Math.max(most, now);
    await new Promise(done => setTimeout(done, 1));
    now -= 1;
    return answer;
  };
  const reads: QuestionReads = {
    find: async () =>
      ({
        rows: Array.from({ length: ROWS }, (_, at) => ({
          id: `A${String(at)}`,
          at: '2026-12-25T10:00:00.000Z',
          raiser: 'board',
        })),
        next: null,
      }) as never,
    show: async () => await hold(undefined as never),
    readAgenda: async id =>
      await hold({
        id,
        state: 'open',
        lead: 'board',
        agenda: { title: `Question ${String(id)}`, links: { tasks: ['F1'] } },
      } as never),
    ferretsOf: async () => await hold(['f1']),
  };
  return { reads, most: () => most };
};
const ask = async (reads: QuestionReads, standing: object, query: Readonly<Record<string, string>>) =>
  await questionRoutes(reads)['GET /v1/questions']({
    request: { query: new Map(Object.entries(query).map(([name, value]) => [name, [value]])) },
    ...standing,
  } as never);

describe('GET /v1/questions with a hundred open items', () => {
  test('never more than six reads in the same moment, and the owner still gets every one', async () => {
    const w = world();
    const answer = await ask(w.reads, ownerStanding(), {});
    expect((JSON.parse(answer.body) as { questions: unknown[] }).questions).toHaveLength(ROWS);
    expect(w.most()).toBeGreaterThan(1);
    expect(w.most()).toBeLessThanOrEqual(6);
  });

  test('and the same for a ferret asking for its own, which gets the title and the task of each', async () => {
    const w = world();
    const answer = await ask(w.reads, ferretStanding('f1' as never), { ferret: 'f1' });
    const questions = (JSON.parse(answer.body) as { questions: { id: string; title: string; tasks: string[] }[] })
      .questions;
    expect(w.most()).toBeLessThanOrEqual(6);
    expect(questions).toHaveLength(ROWS);
    expect(questions[0]).toEqual({ id: 'A0', title: 'Question A0', tasks: ['F1'] });
  });
});

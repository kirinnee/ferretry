import { expect, test } from 'bun:test';
import { PERSON_ORIGIN, type RunnerHandle, type RunnerRequestAnswer } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';

/** The harness seam's `answerRequest`: the ferret's runner answers a request it holds, with no key, for its own ferret only. */
async function running() {
  const f = additivesFixture({});
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const handle = (await f.service.handle(f.id))! as RunnerHandle;
  const seam = (await f.service.harness(f.id))!;
  return { ...f, handle, seam };
}

const ID = '0123456789abcdef';
const answer: RunnerRequestAnswer = { kind: 'choice', number: 1 };

test('a runner that holds no requests of its own is unsupported: its prompts are pane prompts', async () => {
  const f = await running();
  expect(await f.seam.answerRequest?.(ID, answer)).toEqual({ ok: true, value: 'unsupported' });
});

test("a runner that holds them is asked with the ferret's own handle and id, and its outcome is the answer", async () => {
  const f = await running();
  const asked: unknown[][] = [];
  Object.assign(f.runner, {
    answerRequest: async (...args: unknown[]) => {
      asked.push(args);
      return args[1] === ID ? 'answered' : 'gone';
    },
  });
  expect(await f.seam.answerRequest?.(ID, answer)).toEqual({ ok: true, value: 'answered' });
  expect(await f.seam.answerRequest?.('fedcba9876543210', { kind: 'deny' })).toEqual({ ok: true, value: 'gone' });
  expect(asked[0]).toEqual([f.handle, ID, answer, f.id]);
});

test('what a person allowed for the chat is read and taken back at the ferret’s own runner; a runner without it has none', async () => {
  const f = await running();
  expect(await f.seam.chatYeses?.()).toEqual({ ok: true, value: [] });
  expect(await f.seam.takeBackYes?.('a')).toEqual({ ok: true, value: false });
  const asked: unknown[][] = [];
  const yeses = [{ id: 'a', folder: '/work/garden' }];
  Object.assign(f.runner, {
    chatYeses: async (...args: unknown[]) => {
      asked.push(args);
      return yeses;
    },
    takeBackYes: async (...args: unknown[]) => {
      asked.push(args);
      return true;
    },
  });
  expect(await f.seam.chatYeses?.()).toEqual({ ok: true, value: yeses });
  expect(await f.seam.takeBackYes?.('a')).toEqual({ ok: true, value: true });
  expect(asked).toEqual([
    [f.handle, f.id],
    [f.handle, 'a', f.id],
  ]);
});

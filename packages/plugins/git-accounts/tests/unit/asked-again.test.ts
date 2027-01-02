/**
 * A COMMAND THAT WAITS FOR A YES, AND THE OWNER WRITES INSTEAD OF PRESSING: the question is with the ferret, which can write nothing on it,
 * until it runs the same command again. Then it is the owner's again, the same one. A command that was already waiting when the words came asks nothing anew.
 */
import { beforeEach, expect, test } from 'bun:test';
import type { AskId } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { OwnerQuestions, type QuestionKind } from '../../daemon/features/owner-question/owner-question.ts';

const WREN = 'f-wren';
const PHONE = 'device:phone';
const KIND: QuestionKind = {
  key: 'git-accounts.gh:',
  name: 'gh-ask',
  yes: ['Allow once'],
  no: ['No'],
  openMs: 72 * 3_600_000,
  late: 'Its time is over.',
};
let store: StubAsksV2Store;
let clock = 0;
/** What happens while a command waits for its answer. */
let meanwhile: () => Promise<void> = async () => {};
let held: string | undefined;
let questions: OwnerQuestions;
beforeEach(() => {
  store = new StubAsksV2Store();
  // Where the stub's own clock begins.
  clock = Date.parse('2026-12-08T12:00:00.000Z');
  held = undefined;
  meanwhile = async () => {};
  const asks = store.view('git-accounts');
  questions = new OwnerQuestions(
    {
      asks: () => asks,
      nowMs: () => clock,
      sleep: async ms => {
        clock += ms;
        await meanwhile();
      },
      after: () => undefined,
    },
    [KIND],
  );
});

/** The ferret runs its command once. */
const run = async (waitMs = 0) =>
  await questions.ask({
    kind: KIND,
    identity: 'merge-12',
    waitMs,
    book: {
      hold: async next => {
        held = await next(held);
        return { ask: held };
      },
      used: async () => false,
      use: async () => true,
    },
    raise: {
      kind: 'choice',
      options: [{ label: 'Allow once' }, { label: 'No' }],
      title: 'Wren wants to merge pull request 12',
      why: 'All is green.',
      raisedBy: 'daemon',
      about: { kind: 'ferret', ref: WREN },
      urgency: 2,
    },
    words: {
      noAgenda: 'no agenda',
      expired: 'expired',
      closed: 'closed',
      notOwner: 'not the owner',
      waiting: ask => `waiting ${ask}`,
      no: () => 'no',
      unclear: () => 'unclear',
    },
  });
/** The owner writes on it: Asks puts it with the ferret (its own rows hold that over the real store). */
const write = async (): Promise<void> => {
  const ask = store.asks.get(held as AskId) as NonNullable<ReturnType<typeof store.asks.get>>;
  store.asks.set(ask.full.id, { ...ask, full: { ...ask.full, waiting: 'ferret' } });
};
const needsThem = async () => (await store.view('agenda').find({ in: 'me' })).rows.map(each => each.id as string);

test('words leave it with the ferret, and the same command run again puts the same question back', async () => {
  expect(await run()).toMatchObject({ yes: false, waiting: true });
  const id = held as AskId;
  expect(await needsThem()).toEqual([id]);
  await write();
  expect(await needsThem()).toEqual([]);

  expect(await run()).toMatchObject({ yes: false, waiting: true, ask: id });
  expect(await needsThem()).toEqual([id]);

  await store
    .view('agenda')
    .answer(id, { effect: 'choose', choice: 'Allow once' } as never, { requestId: 'yes', by: PHONE });
  expect(await run()).toEqual({ yes: true, ask: id });
});

test('a command that was waiting already when the words came asks nothing anew', async () => {
  let written = false;
  meanwhile = async () => {
    if (written) return;
    written = true;
    await write();
  };
  expect(await run(20_000)).toMatchObject({ yes: false, waiting: true });
  expect(written).toBe(true);
  expect(await needsThem()).toEqual([]);
});

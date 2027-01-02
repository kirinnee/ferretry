/**
 * A COMMAND THAT WAITS FOR A YES, AND THE OWNER WRITES INSTEAD OF PRESSING, over the real Asks: the question is with the ferret, which can write nothing on it,
 * until it runs the same command again. Then it is the owner's again, the same one. A command that was already waiting when the words came asks nothing anew.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { AskId } from '@ferretry/core-asks/contract/v2';
import type { Instant } from '@ferretry/std';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { OwnerQuestions, type QuestionKind } from '../../../daemon/features/owner-question/owner-question.ts';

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
let rig: AsksRig;
let topics: TopicsService;
let clock = 0;
/** What happens while a command waits for its answer. */
let meanwhile: () => Promise<void> = async () => {};
let held: string | undefined;
let questions: OwnerQuestions;
const now = (): Instant => new Date(clock).toISOString() as Instant;
beforeEach(async () => {
  clock = Date.parse('2026-12-28T20:00:00.000Z');
  held = undefined;
  meanwhile = async () => {};
  rig = await asksRig({ now, nowMs: () => clock });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: () => 'unavailable',
  });
  const asks = rig.service().view('git-accounts');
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
afterEach(async () => await rig.dispose());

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
const write = async (words: string): Promise<void> => {
  clock += 1_000;
  const id = held as AskId;
  const etag = (await topics.readAgenda(id, { existing: true }))?.etag;
  await topics.addWords('asks', id, words, { requestId: crypto.randomUUID(), by: PHONE }, etag);
  clock += 1_000;
};
const needsThem = async () => (await rig.service().find('agenda', { in: 'me' })).rows.map(each => each.id as string);

test('words leave it with the ferret, and the same command run again puts the same question back', async () => {
  expect(await run()).toMatchObject({ yes: false, waiting: true });
  const id = held as AskId;
  expect(await needsThem()).toEqual([id]);
  await write('Did you look at it on a phone?');
  clock += 86_400_000;
  expect(await needsThem()).toEqual([]);

  expect(await run()).toMatchObject({ yes: false, waiting: true, ask: id });
  expect(await needsThem()).toEqual([id]);
  expect((await rig.service().show(id))?.wrote).toBe('Did you look at it on a phone?');

  const version = (await rig.service().show(id))?.version as number;
  await rig
    .service()
    .answer('agenda', id, { effect: 'choose', choice: 'Allow once', version } as never, { requestId: 'yes', by: PHONE });
  expect(await run()).toEqual({ yes: true, ask: id });
});

test('a command that was waiting already when the words came asks nothing anew', async () => {
  let written = false;
  meanwhile = async () => {
    if (written) return;
    written = true;
    await write('One moment, please.');
  };
  expect(await run(20_000)).toMatchObject({ yes: false, waiting: true });
  expect(written).toBe(true);
  expect(await needsThem()).toEqual([]);
});

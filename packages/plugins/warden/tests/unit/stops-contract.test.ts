import { describe, expect, test } from 'bun:test';
import { fakeOpenStops } from '../../contract/testing/index.ts';
import {
  ackLine,
  needsOwnerLine,
  needsOwnerWords,
  NeedsOwnerWhySchema,
  STOP_ACK_COMMAND,
  STOP_MAX_STEPS,
  STOP_ONE_MESSAGE_WINDOW_MS,
  STOP_OWNER_CARD_LOOKS,
  STOP_REACHES_OWNER_WITHIN_MS,
  STOP_STEP_MS,
  StopReadSchema,
  StopSchema,
  stopMinutes,
  stopQuestion,
  stopReadWords,
  WardenAckAnswerSchema,
  WardenAckBodySchema,
  WardenOpenStopsPort,
  WardenStopAcked,
  WardenStopNeedsOwner,
} from '../../contract/index.ts';

const AT = '2026-12-24T20:00:00.000Z';
const stop = {
  key: 'loops.money:run-7',
  kind: 'paused' as const,
  by: 'loops',
  at: AT,
  ferrets: [{ id: 'f-1', name: 'worker' }],
  sentence: 'The loop is paused: the login is over its monthly limit.',
  canDo: ['raise the limit', 'wait for the month to turn'],
};

describe('the one number: how long a stop may take to reach the owner', () => {
  test('is 10 minutes a step and at most 3 steps, so 30 minutes at the longest however deep the line is', () => {
    expect(STOP_STEP_MS).toBe(10 * 60_000);
    expect(STOP_MAX_STEPS).toBe(3);
    expect(STOP_REACHES_OWNER_WITHIN_MS).toBe(30 * 60_000);
    expect(stopMinutes(STOP_STEP_MS)).toBe('10 minutes');
    expect(stopMinutes(STOP_REACHES_OWNER_WITHIN_MS)).toBe('30 minutes');
    expect(stopMinutes(60_000)).toBe('1 minute');
  });
  test('stops within 60 seconds of one another are one message, and a plugin card is looked for twice', () => {
    expect(STOP_ONE_MESSAGE_WINDOW_MS).toBe(60_000);
    expect(STOP_OWNER_CARD_LOOKS).toBe(2);
  });
});

describe('what a plugin reports through the door', () => {
  test('is a stop with a key, a kind, who reports it, when, its ferrets, one sentence and what can be done', () => {
    expect(StopSchema.safeParse(stop).success).toBe(true);
    expect(StopSchema.safeParse({ ...stop, ownerOnly: true, ownerCard: true, lead: 'f-9', finished: true }).success).toBe(true);
  });
  test('may name no ferret at all (a paused loop), and then carries no parent unless it names a lead', () => {
    expect(StopSchema.safeParse({ ...stop, ferrets: [] }).success).toBe(true);
  });
  test('refuses what is not a stop: no key, a kind of its own, an empty sentence, a field it does not know', () => {
    expect(StopSchema.safeParse({ ...stop, key: '' }).success).toBe(false);
    expect(StopSchema.safeParse({ ...stop, kind: 'killed' }).success).toBe(false);
    expect(StopSchema.safeParse({ ...stop, sentence: '' }).success).toBe(false);
    expect(StopSchema.safeParse({ ...stop, ownerItem: 'raise-key' }).success).toBe(false);
    expect(StopSchema.safeParse({ ...stop, at: 'yesterday' }).success).toBe(false);
  });
});

describe('the answer: fy warden ack', () => {
  test('takes a stop over with words, or gives the owner the item at once, with how much for money', () => {
    expect(WardenAckBodySchema.safeParse({ numbers: [3], outcome: 'handled', words: 'I raised it' }).success).toBe(true);
    expect(
      WardenAckBodySchema.safeParse({ numbers: [3, 4], outcome: 'needs-owner', words: 'more money', amountUsd: 25 })
        .success,
    ).toBe(true);
  });
  test('is not an ack without words, without a number, or with an amount that no owner is needed for', () => {
    expect(WardenAckBodySchema.safeParse({ numbers: [3], outcome: 'handled', words: '   ' }).success).toBe(false);
    expect(WardenAckBodySchema.safeParse({ numbers: [], outcome: 'handled', words: 'x' }).success).toBe(false);
    expect(WardenAckBodySchema.safeParse({ numbers: [3], outcome: 'handled', words: 'x', amountUsd: 5 }).success).toBe(
      false,
    );
    expect(WardenAckBodySchema.safeParse({ numbers: [0], outcome: 'handled', words: 'x' }).success).toBe(false);
  });
  test('answers which numbers it took and which it refused, and why', () => {
    expect(
      WardenAckAnswerSchema.safeParse({ taken: [3], refused: [{ id: 4, why: 'it was not asked of you' }] }).success,
    ).toBe(true);
  });
  test('has the two lines a question ends with, one number or all of one message', () => {
    expect(STOP_ACK_COMMAND).toBe('fy warden ack');
    expect(ackLine([3])).toBe('fy warden ack 3 "<what happens now>"');
    expect(ackLine([3, 4, 5])).toBe('fy warden ack 3 4 5 "<what happens now>"');
    expect(needsOwnerLine([3])).toBe('fy warden ack 3 --needs-owner "<why>"');
    expect(needsOwnerLine([3], true)).toBe('fy warden ack 3 --needs-owner "<why, how much>" --usd <amount>');
  });
});

describe('the words of the question a parent gets', () => {
  test('say what was stopped, what can be done, how long there is, and the two lines that answer', () => {
    const text = stopQuestion([{ id: 3, kind: 'stopped', sentence: 'worker was stuck for an hour.', canDo: ['start it again'] }], 'lead');
    expect(text).toContain('lead: the Warden stopped something that needs somebody to take it over.');
    expect(text).toContain('3. worker was stuck for an hour.');
    expect(text).toContain('   - start it again');
    expect(text).toContain('Answer within 10 minutes, or it goes to the next one up (the owner within 30 minutes):');
    expect(text).toContain('fy warden ack 3 "<what happens now>"');
    expect(text).toContain('fy warden ack 3 --needs-owner "<why>"');
    expect(text).not.toContain('--usd');
    expect(text).toContain('An ack starts nothing by itself');
  });
  test('are ONE message for several stops, naming a finished one as finished and an owner-only one as such', () => {
    const text = stopQuestion(
      [
        { id: 3, kind: 'closed', sentence: 'a browser was closed.', canDo: [] },
        { id: 4, kind: 'stopped', sentence: 'it finished its work.', canDo: [], finished: true },
        { id: 5, kind: 'paused', sentence: 'the loop is over its limit.', canDo: [], ownerOnly: true, aboutMoney: true },
      ],
      'lead',
    );
    expect(text).toContain('made 3 stops');
    expect(text).toContain('4. (finished) it finished its work.');
    expect(text).toContain('Only the owner can lift the cause of this one.');
    expect(text).toContain('fy warden ack 3 4 5 "<what happens now>"');
    expect(text).toContain('fy warden ack 3 4 5 --needs-owner "<why, how much>" --usd <amount>');
  });
  test('say, for the owner, why they have the item', () => {
    expect(needsOwnerWords({ by: 'asked', ferret: 'f-1' as never, name: 'lead', words: 'raise it', amountUsd: 25 })).toBe(
      'lead asked for you: raise it (about $25)',
    );
    expect(needsOwnerWords({ by: 'nobody-acked', asked: ['lead', 'boss'] })).toBe(
      'nobody took it over (asked lead, boss; 30 minutes at most)',
    );
    expect(needsOwnerWords({ by: 'no-parent' })).toBe('it has no parent to ask');
  });
  test('say, on a page, whether a stop is open, taken over, or settled', () => {
    const open = { key: 'k', id: 1, state: 'open' as const, openedAt: AT, asked: ['lead', 'boss'] };
    expect(stopReadWords(StopReadSchema.parse(open))).toBe('open, asked: lead, boss');
    expect(stopReadWords({ ...open, asked: [] })).toBe('open, asked: nobody yet');
    // No sentence carries a time as ISO or UTC: the page says it in the owner's own zone.
    expect(stopReadWords(open)).not.toMatch(/\d{4}-\d{2}-\d{2}|UTC|Z\b/u);
    expect(
      stopReadWords({ key: 'k', id: 1, state: 'acked', openedAt: AT, asked: ['lead'], by: 'f-1' as never, byName: 'lead', words: 'on it' }),
    ).toBe('taken over by lead: on it');
    expect(stopReadWords({ key: 'k', id: 1, state: 'acked', openedAt: AT, asked: [], by: 'owner', words: 'did it' })).toBe(
      'taken over by you: did it',
    );
    expect(stopReadWords({ key: 'k', id: 1, state: 'acked', openedAt: AT, asked: [], by: 'f-1' as never, words: 'ok' })).toBe(
      'taken over by its parent: ok',
    );
    expect(stopReadWords({ key: 'k', id: 1, state: 'settled', openedAt: AT, asked: [], settled: 'all runs settled' })).toBe(
      'settled: all runs settled',
    );
    expect(stopReadWords({ key: 'k', id: 1, state: 'settled', asked: [] })).toBe('settled: it is over');
  });
});

describe('why the owner is needed, in the read and in the event', () => {
  test('is one of three: the parent asked for the owner, nobody acked, or there is no parent', () => {
    for (const why of [
      { by: 'asked', ferret: 'f-1', name: 'lead', words: 'raise it', amountUsd: 25 },
      { by: 'nobody-acked', asked: ['lead', 'boss', 'top'] },
      { by: 'no-parent' },
    ])
      expect(NeedsOwnerWhySchema.safeParse(why).success).toBe(true);
    expect(NeedsOwnerWhySchema.safeParse({ by: 'nobody-acked', asked: ['a', 'b', 'c', 'd'] }).success).toBe(false);
    expect(NeedsOwnerWhySchema.safeParse({ by: 'asked', ferret: 'f-1', name: 'lead', words: '' }).success).toBe(false);
    expect(NeedsOwnerWhySchema.safeParse({ by: 'somebody' }).success).toBe(false);
  });
});

describe('the two events', () => {
  test('warden.stop-acked says who took it over, with which words, when and how', () => {
    expect(WardenStopAcked.name).toBe('warden.stop-acked');
    const payload = { key: 'k', by: 'owner', words: 'did it', at: AT, outcome: 'handled' };
    expect(WardenStopAcked.schema.safeParse(payload).success).toBe(true);
    expect(WardenStopAcked.schema.safeParse({ ...payload, outcome: 'maybe' }).success).toBe(false);
  });
  test('warden.stop-needs-owner says why, with the words and the amount where there is one', () => {
    expect(WardenStopNeedsOwner.name).toBe('warden.stop-needs-owner');
    const payload = {
      key: 'loops.money:run-7',
      at: AT,
      words: 'more money',
      why: { by: 'asked', ferret: 'f-1', name: 'lead', words: 'more money', amountUsd: 25 },
      amountUsd: 25,
    };
    expect(WardenStopNeedsOwner.schema.safeParse(payload).success).toBe(true);
    expect(WardenStopNeedsOwner.schema.safeParse({ ...payload, why: { by: 'no-parent' } }).success).toBe(true);
    expect(WardenStopNeedsOwner.schema.safeParse({ ...payload, why: undefined }).success).toBe(false);
  });
});

describe('the door a plugin reports through (the fake a plugin tests with)', () => {
  test('is a port of its own name', () => {
    expect(WardenOpenStopsPort.name).toBe('warden.open-stops');
  });
  test('reports idempotently by key, numbers the open points from 1, and reads what is open, acked and settled', async () => {
    const door = fakeOpenStops();
    expect(await door.report(StopSchema.parse(stop))).toEqual({ id: 1 });
    expect(await door.report(StopSchema.parse(stop))).toEqual({ id: 1 });
    expect(await door.report(StopSchema.parse({ ...stop, key: 'other' }))).toEqual({ id: 2 });
    expect(door.reported.map(each => each.key)).toEqual(['loops.money:run-7', 'other']);
    expect(await door.read(['loops.money:run-7', 'never'])).toEqual([
      { key: 'loops.money:run-7', id: 1, state: 'open', openedAt: AT, asked: [] },
    ]);

    door.ack('loops.money:run-7', 'lead', 'I raised the limit');
    expect((await door.read(['loops.money:run-7']))[0]).toMatchObject({ state: 'acked', words: 'I raised the limit', outcome: 'handled' });
    door.ack('owner-less', 'lead', 'ignored');
    door.ack('other', 'owner', 'done');
    expect((await door.read(['other']))[0]).toMatchObject({ by: 'owner' });

    door.needOwner('loops.money:run-7', { by: 'no-parent' });
    door.needOwner('absent', { by: 'no-parent' });
    expect((await door.read(['loops.money:run-7']))[0]).toMatchObject({ outcome: 'needs-owner', needsOwner: { by: 'no-parent' } });

    await door.settle('other', 'all runs settled');
    await door.settle('other', 'again');
    await door.settle('never', 'nothing');
    expect((await door.read(['other']))[0]).toMatchObject({ state: 'settled', settled: 'all runs settled' });
  });
});

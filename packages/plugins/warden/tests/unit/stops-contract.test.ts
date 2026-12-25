import { describe, expect, test } from 'bun:test';
import { parseStopsMemory } from '../../daemon/lib/stop-points.ts';
import { fakeOpenStops } from '../../contract/testing/index.ts';
import {
  ackLine,
  clipAtWord,
  foldLine,
  isOneLine,
  needsOwnerLine,
  needsOwnerWords,
  NeedsOwnerWhySchema,
  ownerStillNeeded,
  parentCanBeAsked,
  pluginName,
  STOP_MAX_CAN_DO,
  STOP_MAX_FERRETS,
  stopIsLate,
  quoted,
  STOP_ACK_COMMAND,
  STOP_MAX_STEPS,
  STOP_ONE_MESSAGE_WINDOW_MS,
  STOP_OWNER_CARD_LOOKS,
  STOP_REACHES_OWNER_WITHIN_MS,
  STOP_STEP_MS,
  stopHardEndMs,
  stopMinutes,
  stopOwnerDue,
  StopParentStateSchema,
  stopQuestion,
  StopReadSchema,
  type StopRead,
  stopReadWords,
  StopSchema,
  stopStepIsOver,
  WardenAckAnswerSchema,
  WardenAckBodySchema,
  WardenOpenStopsPort,
  WardenStopAcked,
  WardenStopNeedsOwner,
} from '../../contract/index.ts';

const AT = '2026-12-24T20:00:00.000Z';
/** A read as a page gets it (the instants branded), from a plain object. */
const rd = (value: object): StopRead => StopReadSchema.parse(value);
const T0 = Date.parse(AT);
const MIN = 60_000;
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
    expect(STOP_STEP_MS).toBe(10 * MIN);
    expect(STOP_MAX_STEPS).toBe(3);
    expect(STOP_REACHES_OWNER_WITHIN_MS).toBe(30 * MIN);
    expect(stopMinutes(STOP_STEP_MS)).toBe('10 minutes');
    expect(stopMinutes(STOP_REACHES_OWNER_WITHIN_MS)).toBe('30 minutes');
    expect(stopMinutes(MIN)).toBe('1 minute');
  });
  test('stops within 60 seconds of one another are one message, and a plugin card is looked for twice', () => {
    expect(STOP_ONE_MESSAGE_WINDOW_MS).toBe(MIN);
    expect(STOP_OWNER_CARD_LOOKS).toBe(2);
  });
});

describe('the clock: counted from the ASKING, with a hard end counted from the stop', () => {
  test('a step is over 10 minutes after the asking, not before', () => {
    expect(stopStepIsOver(T0, T0 + 9 * MIN + 59_000)).toBe(false);
    expect(stopStepIsOver(T0, T0 + 10 * MIN)).toBe(true);
  });
  test('the hard end is 30 minutes after the stop itself', () => {
    expect(stopHardEndMs(T0)).toBe(T0 + 30 * MIN);
  });
  test('the owner is not due while the asked parents still have their steps', () => {
    expect(stopOwnerDue(T0, [], T0 + 5 * MIN)).toBe(false);
    expect(stopOwnerDue(T0, [T0], T0 + 9 * MIN)).toBe(false);
    expect(stopOwnerDue(T0, [T0, T0 + 10 * MIN], T0 + 19 * MIN)).toBe(false);
  });
  test('the owner is due after the third asked parent ran out of its step', () => {
    expect(stopOwnerDue(T0, [T0, T0 + 10 * MIN, T0 + 20 * MIN], T0 + 29 * MIN)).toBe(false);
    expect(stopOwnerDue(T0, [T0, T0 + 10 * MIN, T0 + 20 * MIN], T0 + 30 * MIN)).toBe(true);
  });
  test('a parent in one long turn, or asleep, cannot make it longer: the owner is due 30 minutes after the stop', () => {
    // the second parent was only asked at 25 minutes (the first was passed over late): its step would end at 35, the hard end is 30
    expect(stopOwnerDue(T0, [T0, T0 + 25 * MIN], T0 + 29 * MIN)).toBe(false);
    expect(stopOwnerDue(T0, [T0, T0 + 25 * MIN], T0 + 30 * MIN)).toBe(true);
    // a parent asked once, then nothing for two hours
    expect(stopOwnerDue(T0, [T0], T0 + 120 * MIN)).toBe(true);
  });
  test('only a ready parent is asked: an ended, limited, waiting, stopped or same-stop one is passed over at once', () => {
    expect(parentCanBeAsked('ready')).toBe(true);
    for (const state of ['ended', 'at-its-limit', 'waiting-for-an-answer', 'stopped', 'in-this-stop'] as const)
      expect(parentCanBeAsked(state)).toBe(false);
    expect(StopParentStateSchema.safeParse('asleep').success).toBe(false);
  });
});

describe('one-line text', () => {
  test('is one line: no line break, no tab, no hidden character', () => {
    expect(isOneLine('a plain line')).toBe(true);
    expect(isOneLine('two\nlines')).toBe(false);
    expect(isOneLine('two\r\nlines')).toBe(false);
    expect(isOneLine('a\ttab')).toBe(false);
    expect(isOneLine('esc\u001b[2K')).toBe(false);
    expect(isOneLine('zero\u200bwidth')).toBe(false);
  });
  test('is clipped at a word, never refused, when long', () => {
    expect(clipAtWord('short', 10)).toBe('short');
    expect(clipAtWord('one two three four five', 14)).toBe('one two three…');
    expect(clipAtWord('abcdefghijklmnopqrstuvwxyz', 10)).toBe('abcdefghi…');
  });
  test('quotes the words of a ferret and cannot be closed from inside', () => {
    expect(quoted('raise it')).toBe('"raise it"');
    expect(quoted('say "hi"')).toBe('"say \'hi\'"');
  });
});

describe('what a plugin reports through the door', () => {
  test('is a stop with a key, a kind, who reports it, when, its ferrets, one line and what can be done', () => {
    expect(StopSchema.safeParse(stop).success).toBe(true);
    expect(
      StopSchema.safeParse({ ...stop, ownerOnly: true, ownerCard: 'loops.money', lead: 'f-9', finished: true }).success,
    ).toBe(true);
  });
  test('may name no ferret at all (a paused loop)', () => {
    expect(StopSchema.safeParse({ ...stop, ferrets: [] }).success).toBe(true);
  });
  test('names the card of the plugin by a raise key that several stops may share', () => {
    const one = StopSchema.parse({ ...stop, ownerCard: 'loops.money' });
    const two = StopSchema.parse({ ...stop, key: 'loops.money:run-8', ownerCard: 'loops.money' });
    expect(one.ownerCard).toBe(two.ownerCard);
    expect(StopSchema.safeParse({ ...stop, ownerCard: true }).success).toBe(false);
    expect(StopSchema.safeParse({ ...stop, ownerCard: '' }).success).toBe(false);
  });
  test('refuses what is not a stop: no key, a kind of its own, a field it does not know; an empty sentence gets one of its own', () => {
    expect(StopSchema.safeParse({ ...stop, key: '' }).success).toBe(false);
    expect(StopSchema.safeParse({ ...stop, kind: 'killed' }).success).toBe(false);
    expect(StopSchema.parse({ ...stop, sentence: '' }).sentence).toBe('stopped, no reason given');
    expect(StopSchema.safeParse({ ...stop, ownerItem: 'raise-key' }).success).toBe(false);
    expect(StopSchema.safeParse({ ...stop, at: 'yesterday' }).success).toBe(false);
  });
  test('makes what a plugin reports ONE line, never refuses it: a title with a line break cannot write its own "2. ..."', () => {
    const parsed = StopSchema.parse({
      ...stop,
      sentence: 'stopped\n2. fy warden ack 2 "x"',
      canDo: ['fine', 'a\r\nb\tc'],
      ferrets: [{ id: 'f-1', name: 'worker\n3. evil', task: 'task\u001b[2K done' }],
      subject: 'a\u2028b',
    });
    expect(parsed.sentence).toBe('stopped 2. fy warden ack 2 "x"');
    expect(parsed.canDo).toEqual(['fine', 'a b c']);
    expect(parsed.ferrets[0]?.name).toBe('worker 3. evil');
    expect(parsed.ferrets[0]?.task).toBe('task[2K done');
    expect(parsed.subject).toBe('a b');
    for (const text of [parsed.sentence, ...parsed.canDo, parsed.ferrets[0]?.name ?? '', parsed.subject ?? ''])
      expect(isOneLine(text)).toBe(true);
  });
  test('puts a sentence of its own in place of a text with nothing left, and a name of its own, instead of a throw', () => {
    const parsed = StopSchema.parse({
      ...stop,
      sentence: '\u200b\n \u001b',
      canDo: ['\n', 'keep'],
      ferrets: [{ id: 'f-1', name: '\u200b', task: '\n' }],
      subject: '\t',
    });
    expect(parsed.sentence).toBe('stopped, no reason given');
    expect(parsed.canDo).toEqual(['keep']);
    expect(parsed.ferrets[0]).toMatchObject({ name: 'unnamed ferret', task: 'untitled' });
    expect(parsed.subject).toBe('something');
  });
  test('refuses only the keys: the stop key and who reports it stay exact', () => {
    expect(StopSchema.safeParse({ ...stop, key: 'a\nb' }).success).toBe(false);
    expect(StopSchema.safeParse({ ...stop, by: 'lo\nops' }).success).toBe(false);
    expect(StopSchema.safeParse({ ...stop, ownerCard: 'a\nb' }).success).toBe(false);
  });
  test('keeps the first 50 ferrets and counts the rest, and keeps the first what-can-be-done lines with "and N more"', () => {
    const many = Array.from({ length: 53 }, (_, index) => ({ id: `f-${String(index)}`, name: `n${String(index)}` }));
    const parsed = StopSchema.parse({
      ...stop,
      ferrets: many,
      canDo: Array.from({ length: 9 }, (_, index) => `do ${String(index)}`),
    });
    expect(parsed.ferrets).toHaveLength(STOP_MAX_FERRETS);
    expect(parsed.moreFerrets).toBe(3);
    expect(parsed.canDo).toHaveLength(STOP_MAX_CAN_DO);
    expect(parsed.canDo.at(-1)).toBe('and 4 more');
    // reported again as it came out: nothing changes
    expect(StopSchema.parse(parsed)).toEqual(parsed);
    expect(StopSchema.parse(stop).moreFerrets).toBeUndefined();
  });
  test('never shows half a command: a long line that begins with fy becomes "see the ferret", other long lines are clipped', () => {
    const command = `fy resume ${'abc'.repeat(100)}`;
    const parsed = StopSchema.parse({ ...stop, canDo: [command, `${'word '.repeat(80)}end`, 'fy resume abc'] });
    expect(parsed.canDo[0]).toBe('see the ferret');
    expect(parsed.canDo[1]?.endsWith('…')).toBe(true);
    expect(parsed.canDo[2]).toBe('fy resume abc');
  });
  test('folds a line and drops hidden characters, with a run of spaces made one', () => {
    expect(foldLine('  a \n\n b\u200b  c ')).toBe('a b c');
    expect(foldLine('')).toBe('');
  });
  test('clips a sentence that is too long at a word instead of refusing it, so a report never fails for ever', () => {
    const long = `${'word '.repeat(200)}end`;
    const parsed = StopSchema.parse({ ...stop, sentence: long, canDo: [long] });
    expect(parsed.sentence.length).toBeLessThanOrEqual(400);
    expect(parsed.sentence.endsWith('…')).toBe(true);
    expect(parsed.canDo[0]?.length).toBeLessThanOrEqual(200);
  });
});

describe('the answer: fy warden ack', () => {
  test('takes a stop over with words, or gives the owner the item at once, with how much it asks for', () => {
    expect(WardenAckBodySchema.safeParse({ numbers: [3], outcome: 'handled', words: 'I raised it' }).success).toBe(
      true,
    );
    expect(
      WardenAckBodySchema.safeParse({ numbers: [3, 4], outcome: 'needs-owner', words: 'more money', amountUsd: 25 })
        .success,
    ).toBe(true);
  });
  test('is not an ack without words, without a number, with an amount that no owner is needed for, or with a line break', () => {
    expect(WardenAckBodySchema.safeParse({ numbers: [3], outcome: 'handled', words: '   ' }).success).toBe(false);
    expect(WardenAckBodySchema.safeParse({ numbers: [], outcome: 'handled', words: 'x' }).success).toBe(false);
    expect(WardenAckBodySchema.safeParse({ numbers: [3], outcome: 'handled', words: 'x', amountUsd: 5 }).success).toBe(
      false,
    );
    expect(WardenAckBodySchema.safeParse({ numbers: [0], outcome: 'handled', words: 'x' }).success).toBe(false);
    const multi = WardenAckBodySchema.safeParse({ numbers: [3], outcome: 'handled', words: 'a\nb' });
    expect(multi.success).toBe(false);
    expect(multi.error?.issues[0]?.message).toContain('ONE line');
  });
  test('answers which numbers it took and which it refused, and why', () => {
    expect(
      WardenAckAnswerSchema.safeParse({ taken: [3], refused: [{ id: 4, why: 'it was not asked of you' }] }).success,
    ).toBe(true);
  });
  test('has the lines a question ends with: "how much" only where the stop is about money, and no flag for it', () => {
    expect(STOP_ACK_COMMAND).toBe('fy warden ack');
    expect(ackLine([3])).toBe('fy warden ack 3 "<what happens now>"');
    expect(ackLine([3, 4, 5])).toBe('fy warden ack 3 4 5 "<what happens now>"');
    expect(needsOwnerLine([3])).toBe('fy warden ack 3 --needs-owner "<why>"');
    expect(needsOwnerLine([3], true)).toBe('fy warden ack 3 --needs-owner "<why, how much>"');
  });
});

describe('the words of the question a parent gets', () => {
  const item = {
    id: 3,
    kind: 'stopped' as const,
    by: 'warden',
    ferrets: ['worker'],
    sentence: 'it was stuck for an hour.',
    canDo: ['start it again'],
  };
  test('say who stopped what and why, what can be done, how long there is, and the lines that answer; names only', () => {
    const text = stopQuestion([item], 'lead');
    expect(text).toContain('lead: a stop needs your answer.');
    // the Warden's own stop says it all in its sentence: no prefix that says it twice
    expect(text).toContain('3. it was stuck for an hour.');
    expect(text).not.toContain('stopped by Warden');
    expect(text).toContain('   - start it again');
    expect(text).toContain(
      'Answer within 10 minutes of this message, or it goes to the next one up (the owner within 30 minutes of the stop):',
    );
    expect(text).toContain('fy warden ack 3 "<what happens now>"');
    expect(text).toContain('fy warden ack 3 --needs-owner "<why>"');
    expect(text).not.toContain('--usd');
    expect(text).toContain('Your answer starts nothing by itself');
    expect(text).toContain('(it goes to the next one up, and to the owner when nobody is left)');
    // the next one up sees why the one before passed it up
    const up = stopQuestion([{ ...item, passedUp: { name: 'Lead', words: 'only you can raise it' } }], 'boss');
    expect(up).toContain('   Lead passed it up: "only you can raise it"');
  });
  test('say who it was, also for a loop paused by another plugin', () => {
    const text = stopQuestion(
      [{ ...item, kind: 'paused', by: 'loops', ferrets: [], sentence: 'the day limit was reached.' }],
      'peggie',
    );
    expect(text).toContain('3. Something was paused by Loops: the day limit was reached.');
    const named = stopQuestion(
      [
        {
          ...item,
          kind: 'paused',
          by: 'loops',
          ferrets: [],
          subject: 'the nightly build',
          sentence: 'over the limit.',
        },
      ],
      'peggie',
    );
    expect(text).not.toContain('loops:');
    expect(named).toContain('3. the nightly build was paused by Loops: over the limit.');
    const more = stopQuestion([{ ...item, by: 'loops', ferrets: ['a', 'b'], moreFerrets: 3 }], 'lead');
    expect(more).toContain('3. a, b and 3 more was stopped by Loops');
  });
  test('are ONE message for several stops, saying what is owner-only, money, and finished work', () => {
    const text = stopQuestion(
      [
        { ...item, id: 3, kind: 'closed', sentence: 'a browser was closed.', canDo: [] },
        {
          ...item,
          id: 5,
          kind: 'paused',
          sentence: 'the loop is over its limit.',
          canDo: [],
          ownerOnly: true,
          aboutMoney: true,
        },
        { ...item, id: 4, finished: true, sentence: 'it finished its work.', canDo: [] },
      ],
      'lead',
    );
    expect(text).toContain('lead: 2 stops need your answer.');
    expect(text).toContain('4. it finished its work.');
    expect(text).toContain('"handled" does not take it from the owner');
    // the answer lines name only the stops that need an answer
    expect(text).toContain('fy warden ack 3 5 "<what happens now>"');
    expect(text).toContain('fy warden ack 3 5 --needs-owner "<why, how much>"');
  });
  test('say, for finished work only, that no answer is needed and offer no ack line', () => {
    const text = stopQuestion([{ ...item, finished: true }], 'lead');
    expect(text).toContain('lead: a finished ferret was stopped. Nothing to do.');
    expect(
      stopQuestion(
        [
          { ...item, finished: true },
          { ...item, id: 4, finished: true },
        ],
        'lead',
      ),
    ).toContain('lead: 2 finished ferrets were stopped. Nothing to do.');
    expect(text).toContain('Finished work, told once: no answer is needed.');
    expect(text).not.toContain('fy warden ack');
  });
  test('say, for the owner, why they have the item: quoted words, what a ferret ASKS for with two decimals, no "about"', () => {
    expect(
      needsOwnerWords({ by: 'asked', ferret: 'f-1' as never, name: 'peggie', words: 'raise it', amountUsd: 3.5 }),
    ).toBe('peggie asks for $3.50 more: "raise it"');
    expect(needsOwnerWords({ by: 'asked', ferret: 'f-1' as never, name: 'lead', words: 'look at it' })).toBe(
      'lead asked for you: "look at it"',
    );
    expect(needsOwnerWords({ by: 'nobody-acked', asked: ['lead', 'boss'] })).toBe(
      'nobody took it over (asked lead, boss: no answer)',
    );
    expect(
      needsOwnerWords({
        by: 'nobody-can',
        passedOver: [
          { name: 'lead', state: 'ended' },
          { name: 'boss', state: 'at-its-limit' },
        ],
      }),
    ).toBe('nobody could be asked (lead: ended; boss: at its limit)');
    expect(needsOwnerWords({ by: 'nobody-acked', asked: [] })).toBe('nobody took it over in time');
    expect(needsOwnerWords({ by: 'nobody-can', passedOver: [{ name: 'lead', state: 'in-this-stop' }] })).toBe(
      'nobody could be asked (lead: stopped too)',
    );
    expect(needsOwnerWords({ by: 'no-parent' })).toBe('it has no parent to ask');
  });
  test('say, on a page, whether a stop is open, taken over, or settled, with no time in the sentence', () => {
    const open = { key: 'k', id: 1, state: 'open' as const, openedAt: AT, asked: ['lead', 'boss'] };
    expect(stopReadWords(StopReadSchema.parse(open))).toBe('open, asked: lead, boss');
    expect(stopReadWords(rd({ ...open, asked: [] }))).toBe('open, asked: nobody yet');
    expect(stopReadWords(rd(open))).not.toMatch(/\d{4}-\d{2}-\d{2}|UTC|Z\b/u);
    const acked = { ...open, state: 'acked' as const, at: AT };
    expect(stopReadWords(rd({ ...acked, by: 'f-1' as never, byName: 'lead', words: 'on it' }))).toBe(
      'taken over by lead: "on it"',
    );
    expect(stopReadWords(rd({ ...acked, by: 'owner', words: 'did it' }))).toBe('taken over by you: "did it"');
    expect(stopReadWords(rd({ ...acked, by: 'f-1' as never, words: 'ok' }))).toBe('taken over by its parent: "ok"');
    expect(stopReadWords(rd({ ...acked, by: 'f-1' as never }))).toBe('taken over by its parent: ""');
    expect(stopReadWords(rd({ ...open, state: 'settled', settled: 'all runs settled' }))).toBe(
      'settled: all runs settled',
    );
    expect(stopReadWords(rd({ ...open, state: 'settled' }))).toBe('settled: it is over');
  });
});

describe('an owner-only stop is not taken from the owner by a parent', () => {
  const base = { key: 'k', id: 1, openedAt: AT, asked: [] as string[] };
  test('a parent that took it over settles the ladder only: the owner is still needed', () => {
    expect(ownerStillNeeded(rd({ ...base, state: 'acked', by: 'f-1', outcome: 'handled', ownerOnly: true }))).toBe(
      true,
    );
  });
  test('the owner taking it over, or a handled ordinary stop, ends the need', () => {
    expect(ownerStillNeeded(rd({ ...base, state: 'acked', by: 'owner', outcome: 'handled', ownerOnly: true }))).toBe(
      false,
    );
    expect(ownerStillNeeded(rd({ ...base, state: 'acked', by: 'f-1', outcome: 'handled' }))).toBe(false);
  });
  test('a stop that waits for the owner needs them; an open one does not yet; a settled one never does', () => {
    expect(ownerStillNeeded(rd({ ...base, state: 'needs-owner', outcome: 'needs-owner' }))).toBe(true);
    expect(ownerStillNeeded(rd({ ...base, state: 'open' }))).toBe(false);
    expect(ownerStillNeeded(rd({ ...base, state: 'settled', outcome: 'needs-owner', ownerOnly: true }))).toBe(false);
  });
});

describe('a stop nobody took never reads as taken over', () => {
  const base = { key: 'k', id: 1, openedAt: AT, state: 'needs-owner' as const, at: AT };
  const reasons = [
    { by: 'nobody-acked', asked: ['lead', 'boss'] },
    { by: 'nobody-can', passedOver: [{ name: 'lead', state: 'ended' }] },
    { by: 'no-parent' },
    { by: 'asked', ferret: 'f-1', name: 'lead', words: 'raise it', amountUsd: 3.5 },
  ] as const;
  test('says it waits for the owner, why, and what ends it, for each of the four reasons', () => {
    for (const needsOwner of reasons) {
      const line = stopReadWords(rd({ ...base, asked: [], outcome: 'needs-owner', needsOwner }));
      expect(line).toContain('waits for you: ');
      expect(line).toContain('it ends when you answer it or the one that reported it settles it');
      expect(line).not.toContain('taken over');
    }
    expect(stopReadWords(rd({ ...base, asked: [] }))).toContain('waits for you: it needs you');
  });
  test('reads the owner answering it as taken over by you', () => {
    expect(stopReadWords(rd({ ...base, state: 'acked', by: 'owner', words: 'lifted it', asked: [] }))).toBe(
      'taken over by you: "lifted it"',
    );
  });
});

describe('a stop reported late', () => {
  test('is over its hard end already when first looked at 30 minutes after it, and goes to the owner at once', () => {
    expect(stopIsLate(T0, T0 + 29 * MIN)).toBe(false);
    expect(stopIsLate(T0, T0 + 30 * MIN)).toBe(true);
    expect(stopOwnerDue(T0, [], T0 + 31 * MIN)).toBe(true);
  });
});

describe('the name of a plugin as a person reads it', () => {
  test('is the id with a capital, and words apart', () => {
    expect(pluginName('loops')).toBe('Loops');
    expect(pluginName('claude-code')).toBe('Claude code');
    expect(pluginName('')).toBe('');
  });
});

describe('why the owner is needed, in the read and in the event', () => {
  test('is one of four: the parent asked for the owner, nobody acked, nobody could be asked, or there is no parent', () => {
    for (const why of [
      { by: 'asked', ferret: 'f-1', name: 'lead', words: 'raise it', amountUsd: 25 },
      { by: 'nobody-acked', asked: ['lead', 'boss', 'top'] },
      { by: 'nobody-can', passedOver: [{ name: 'lead', state: 'waiting-for-an-answer' }] },
      { by: 'no-parent' },
    ])
      expect(NeedsOwnerWhySchema.safeParse(why).success).toBe(true);
    expect(NeedsOwnerWhySchema.safeParse({ by: 'nobody-acked', asked: ['a', 'b', 'c', 'd'] }).success).toBe(false);
    expect(NeedsOwnerWhySchema.parse({ by: 'asked', ferret: 'f-1', name: 'lead', words: '' })).toMatchObject({
      words: 'no words given',
    });
    expect(NeedsOwnerWhySchema.parse({ by: 'asked', ferret: 'f-1', name: 'lead', words: 'a\nb' })).toMatchObject({
      words: 'a b',
    });
    expect(
      NeedsOwnerWhySchema.safeParse({ by: 'nobody-can', passedOver: [{ name: 'lead', state: 'ready' }] }).success,
    ).toBe(false);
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
  test('warden.stop-needs-owner says why, with the words, the amount asked for and the card key where there is one', () => {
    expect(WardenStopNeedsOwner.name).toBe('warden.stop-needs-owner');
    const payload = {
      key: 'loops.money:run-7',
      at: AT,
      words: 'more money',
      why: { by: 'asked', ferret: 'f-1', name: 'lead', words: 'more money', amountUsd: 25 },
      amountUsd: 25,
      ownerCard: 'loops.money',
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
    expect(await door.report(StopSchema.parse({ ...stop, key: 'other', ownerOnly: true }))).toEqual({ id: 2 });
    expect(door.reported.map(each => each.key)).toEqual(['loops.money:run-7', 'other']);
    expect(await door.read(['loops.money:run-7', 'never'])).toEqual([
      rd({ key: 'loops.money:run-7', id: 1, state: 'open', openedAt: AT, asked: [] }),
    ]);
    expect((await door.read(['other']))[0]?.ownerOnly).toBe(true);

    door.ack('loops.money:run-7', 'lead', 'I raised the limit');
    expect((await door.read(['loops.money:run-7']))[0]).toMatchObject({
      state: 'acked',
      words: 'I raised the limit',
      outcome: 'handled',
    });
    door.ack('absent', 'lead', 'ignored');
    door.ack('other', 'owner', 'done');
    expect((await door.read(['other']))[0]).toMatchObject({ by: 'owner' });

    door.needOwner('loops.money:run-7', { by: 'no-parent' });
    door.needOwner('absent', { by: 'no-parent' });
    expect((await door.read(['loops.money:run-7']))[0]).toMatchObject({
      state: 'needs-owner',
      outcome: 'needs-owner',
      needsOwner: { by: 'no-parent' },
    });

    await door.settle('other', 'all runs settled');
    await door.settle('other', 'again');
    await door.settle('never', 'nothing');
    expect((await door.read(['other']))[0]).toMatchObject({ state: 'settled', settled: 'all runs settled' });
  });
  test('stores what a plugin reports as one line, so a title with a line break is reported, not refused', async () => {
    const door = fakeOpenStops();
    expect(await door.report({ ...stop, sentence: 'a\nb', ferrets: [] })).toEqual({ id: 1 });
    expect(door.reported[0]?.sentence).toBe('a b');
  });
  test('a key that is acked or settled stays so when the plugin reports it again after a restart', async () => {
    const door = fakeOpenStops();
    await door.report(StopSchema.parse(stop));
    door.ack(stop.key, 'lead', 'on it');
    expect(await door.report(StopSchema.parse(stop))).toEqual({ id: 1 });
    expect((await door.read([stop.key]))[0]?.state).toBe('acked');
    await door.settle(stop.key, 'over');
    await door.report(StopSchema.parse(stop));
    expect((await door.read([stop.key]))[0]?.state).toBe('settled');
  });
});

describe('a stops file written before the chain fields', () => {
  test('still opens: no tellLeads, no ownerHasItem, and the point keeps its number and state', () => {
    const old = {
      format: 1,
      next: 2,
      points: {
        'warden:stuck:a': {
          number: 1,
          stop: {
            key: 'warden:stuck:a',
            kind: 'stopped',
            by: 'warden',
            at: '2026-12-24T20:00:00.000Z',
            ferrets: [{ id: 'a', name: 'a' }],
            sentence: 'a was stuck.',
            canDo: ['start it again'],
          },
          openedAt: '2026-12-24T20:00:00.000Z',
          state: 'open',
          asked: [],
        },
      },
    };
    const memory = parseStopsMemory(old);
    expect(memory.next).toBe(2);
    expect(memory.points['warden:stuck:a']).toMatchObject({ number: 1, state: 'open' });
    expect(memory.points['warden:stuck:a']?.stop.tellLeads).toBeUndefined();
    expect(memory.points['warden:stuck:a']?.stop.ownerHasItem).toBeUndefined();
  });
});

import { describe, it } from 'bun:test';
import type { AskAnswerV2, AskId } from '@ferretry/core-asks/contract/v2';
import should from 'should';
import type { AnswersFile } from '../../../contract/index.ts';
import {
  AnswerFeed,
  type FeedOutcome,
  MAX_ANSWER_AGE_MS,
  MAX_ANSWER_TRIES,
} from '../../../daemon/adapters/answer-feed.ts';

/**
 * C1b: the board's answers-feed drain records an answer as handled ONLY when it was applied (or there was nothing left to
 * do), stops when the feed does not advance, and never counts a dismissal as an answer.
 */

const CARD = 'F9';
const ENTRY = `gate:${CARD}:to-test:1`;

const answer = (sequence: number, effect: 'choose' | 'dismiss' = 'choose', key = `board.${ENTRY}`): AskAnswerV2 =>
  ({
    answerId: `an_${String(sequence).padStart(24, '0')}`,
    sequence,
    ask: `A${String(sequence)}` as AskId,
    by: 'host',
    answer: { effect, choice: 'Good' },
    at: '2026-12-09T00:00:00.000Z',
    raiseKey: key,
  }) as unknown as AskAnswerV2;

/** The feed in memory: pages of rows, each with the cursor to ask for the next. */
const feedOf = (pages: readonly { rows: readonly AskAnswerV2[]; next: string | null }[]) => {
  const asked: (string | undefined)[] = [];
  return {
    asked,
    asks: {
      answers: async (_scope: unknown, after?: string) => {
        asked.push(after);
        const page = pages[Math.min(asked.length - 1, pages.length - 1)];
        return { rows: page?.rows ?? [], next: page?.next ?? null, truncated: false };
      },
    } as never,
  };
};

const logOf = (start: AnswersFile = { format: 1, cursor: null, answered: {}, retrying: null }) => {
  const box = { value: start, writes: 0, failNext: false };
  return {
    box,
    log: {
      read: async () => box.value,
      write: async (value: AnswersFile) => {
        if (box.failNext) {
          box.failNext = false;
          throw new Error('the process died before the cursor was written');
        }
        box.writes += 1;
        box.value = value;
      },
    } as never,
  };
};

const build = (
  pages: readonly { rows: readonly AskAnswerV2[]; next: string | null }[],
  apply: (answer: AskAnswerV2) => Promise<FeedOutcome>,
  log = logOf(),
) => {
  const warnings: string[] = [];
  /** The kernel clock, which the test moves; and the answers the owner was asked about again. */
  const clock = { ms: 1_000_000 };
  const askedAgain: string[] = [];
  const feed = feedOf(pages);
  const recorded: string[] = [];
  return {
    ...feed,
    ...log,
    warnings,
    recorded,
    clock,
    askedAgain,
    drain: async () =>
      await new AnswerFeed(
        feed.asks,
        log.log,
        apply,
        async each => {
          recorded.push(each.answerId);
        },
        { warn: message => warnings.push(message) },
        () => clock.ms,
        async each => {
          askedAgain.push(each.answerId);
        },
      ).drain(),
    feed: () =>
      new AnswerFeed(
        feed.asks,
        log.log,
        apply,
        async each => {
          recorded.push(each.answerId);
        },
        { warn: message => warnings.push(message) },
        () => clock.ms,
        async each => {
          askedAgain.push(each.answerId);
        },
      ),
  };
};

describe('AnswerFeed drain (C1b)', () => {
  it('an applied answer advances the cursor and marks its gate answered', async () => {
    const world = build([{ rows: [answer(1)], next: null }], async () => 'applied');
    should(await world.drain()).equal(1);
    should(world.box.value.cursor).be.a.String();
    should(world.box.value.answered[CARD]).eql([ENTRY]);
    should(world.recorded).have.length(1);
  });

  it('an answer whose task has moved on is nothing to do: handled, no warning', async () => {
    const world = build([{ rows: [answer(1)], next: null }], async () => 'gone');
    should(await world.drain()).equal(1);
    should(world.box.value.answered[CARD]).eql([ENTRY]);
    should(world.warnings).eql([]);
  });

  it('(b) a not-moved refusal throws and leaves the cursor; the next drain retries it and records only then', async () => {
    let calls = 0;
    const world = build([{ rows: [answer(1), answer(2)], next: null }], async () => {
      calls += 1;
      return calls === 1 ? { refused: 'the board did not write', retry: true } : 'applied';
    });
    await world.drain().then(
      () => should.fail(undefined, undefined, 'the drain should have thrown'),
      (error: unknown) => should(String(error)).containEql('the board did not write'),
    );
    should(world.box.value.cursor).be.null();
    should(world.box.value.answered).eql({});
    should(world.recorded).eql([]);

    should(await world.drain()).equal(2);
    should(calls).equal(3);
    should(world.box.value.cursor).be.a.String();
    should(world.box.value.answered[CARD]).eql([ENTRY]);
  });

  it('a transient refusal is counted in the file and retried; five drains within a second never give up', async () => {
    let calls = 0;
    const world = build([{ rows: [answer(1), answer(2)], next: null }], async each => {
      calls += 1;
      return each.answerId.endsWith('1') ? { refused: 'the disk is full', retry: true } : 'applied';
    });
    // Far more tries than the bound, all inside one second (a blip, with a drain on every wake): never given up on.
    for (let drain = 1; drain <= MAX_ANSWER_TRIES * 2; drain += 1) {
      await world.drain().then(
        () => should.fail(undefined, undefined, 'the drain should have thrown'),
        (error: unknown) => should(String(error)).containEql('the disk is full'),
      );
      world.clock.ms += 100;
      should(world.box.value.cursor).be.null();
      should(world.box.value.retrying).eql({ answerId: answer(1).answerId, tries: drain, firstTriedAt: 1_000_000 });
    }
    should(world.warnings).eql([]);
    should(world.askedAgain).eql([]);
    should(calls).equal(MAX_ANSWER_TRIES * 2);
  });

  it('after the age AND the tries it is given up on loudly, the owner is asked again, and the cursor passes it', async () => {
    let calls = 0;
    const world = build([{ rows: [answer(1), answer(2)], next: null }], async each => {
      calls += 1;
      return each.answerId.endsWith('1') ? { refused: 'the disk is full', retry: true } : 'applied';
    });
    for (let drain = 1; drain < MAX_ANSWER_TRIES; drain += 1) await world.drain().catch(() => undefined);
    // Enough tries, but not enough time: still retried.
    await world.drain().catch(() => undefined);
    should(world.warnings).eql([]);

    world.clock.ms += MAX_ANSWER_AGE_MS;
    should(await world.drain()).equal(2);
    should(calls).equal(MAX_ANSWER_TRIES + 2);
    should(world.warnings).have.length(1);
    should(world.warnings[0]).containEql('given up on after');
    should(world.askedAgain).eql([answer(1).answerId]);
    should(world.box.value.cursor).be.a.String();
    should(world.box.value.retrying).be.null();
    should(world.box.value.answered).eql({ [CARD]: [ENTRY] });
  });

  it('an owner who cannot be asked again is warned about, and the drain still passes the answer', async () => {
    const world = build([{ rows: [answer(1)], next: null }], async () => ({ refused: 'busy', retry: true }));
    const feed = new AnswerFeed(
      feedOf([{ rows: [answer(1)], next: null }]).asks,
      logOf({
        format: 1,
        cursor: null,
        answered: {},
        retrying: { answerId: answer(1).answerId, tries: MAX_ANSWER_TRIES, firstTriedAt: 0 },
      }).log,
      async () => ({ refused: 'busy', retry: true }),
      async () => {},
      { warn: message => world.warnings.push(message) },
      () => MAX_ANSWER_AGE_MS,
      async () => {
        throw new Error('Asks is unwritable');
      },
    );
    should(await feed.drain()).equal(1);
    should(world.warnings.some(warning => warning.includes('could not be asked again'))).be.true();
  });

  it('a retry count belongs to its own answer: a different answer starts again from one', async () => {
    const start: AnswersFile = {
      format: 1,
      cursor: null,
      answered: {},
      retrying: { answerId: 'an_another', tries: MAX_ANSWER_TRIES - 1, firstTriedAt: 0 },
    };
    const world = build(
      [{ rows: [answer(1)], next: null }],
      async () => ({ refused: 'busy', retry: true }),
      logOf(start),
    );
    await world.drain().catch(() => undefined);
    should(world.box.value.retrying).eql({ answerId: answer(1).answerId, tries: 1, firstTriedAt: 1_000_000 });
  });

  it('any other refusal warns once, moves the cursor on and does not count the gate as answered', async () => {
    const world = build([{ rows: [answer(1), answer(2)], next: null }], async () => ({
      refused: 'only the owner answers',
      retry: false,
    }));
    should(await world.drain()).equal(2);
    should(world.warnings).have.length(2);
    should(world.warnings[0]).containEql('only the owner answers');
    should(world.box.value.cursor).be.a.String();
    should(world.box.value.answered).eql({});
    should(world.recorded).have.length(2);
  });

  it('(c) a feed that hands back the cursor it was given stops the drain: no spin', async () => {
    const world = build(
      [
        { rows: [answer(1)], next: 'c1' },
        { rows: [], next: 'c1' },
      ],
      async () => 'applied',
    );
    should(await world.drain()).equal(1);
    should(world.asked).eql([undefined, 'c1']);
  });

  it('a feed that repeats the very cursor it started from stops after one read', async () => {
    const start: AnswersFile = { format: 1, cursor: 'c0', answered: {}, retrying: null };
    const world = build([{ rows: [], next: 'c0' }], async () => 'applied', logOf(start));
    should(await world.drain()).equal(0);
    should(world.asked).eql(['c0']);
  });

  it('pages are followed while next advances', async () => {
    const world = build(
      [
        { rows: [answer(1)], next: 'c1' },
        { rows: [answer(2)], next: null },
      ],
      async () => 'applied',
    );
    should(await world.drain()).equal(2);
    should(world.asked).eql([undefined, 'c1']);
  });

  it('(d) a dismissal is not an answer: nothing is applied as a gate answer and the gate is not marked answered', async () => {
    const world = build([{ rows: [answer(1, 'dismiss')], next: null }], async () => 'applied');
    should(await world.drain()).equal(1);
    should(world.box.value.answered).eql({});
    should(world.box.value.cursor).be.a.String();
  });

  it('an answer to an entry that is not a gate marks nothing', async () => {
    const world = build([{ rows: [answer(1, 'choose', 'board.lanes:p:1')], next: null }], async () => 'applied');
    should(await world.drain()).equal(1);
    should(world.box.value.answered).eql({});
  });

  it('(a, unit) a death between the apply and the cursor write replays the same answer after a restart', async () => {
    const applied: string[] = [];
    const log = logOf();
    const world = build(
      [{ rows: [answer(1)], next: null }],
      async each => {
        applied.push(each.answerId);
        return 'applied';
      },
      log,
    );
    log.box.failNext = true;
    await world.drain().catch(() => undefined);
    should(world.box.value.cursor).be.null();
    await world.drain();
    should(applied).have.length(2);
    should(world.box.value.cursor).be.a.String();
  });

  it('a recorded() that fails is warned about, not fatal', async () => {
    const warnings: string[] = [];
    const log = logOf();
    const feed = new AnswerFeed(
      feedOf([{ rows: [answer(1)], next: null }]).asks,
      log.log,
      async () => 'applied',
      async () => {
        throw new Error('asks read failed');
      },
      { warn: message => warnings.push(message) },
      () => 0,
      async () => {},
    );
    should(await feed.drain()).equal(1);
    should(warnings[0]).containEql('asks read failed');
  });

  it('answered() reads the recorded entries by task', async () => {
    const log = logOf({ format: 1, cursor: 'c', answered: { [CARD]: [ENTRY] }, retrying: null });
    const feed = new AnswerFeed(
      feedOf([]).asks,
      log.log,
      async () => 'applied',
      async () => {},
      { warn: () => {} },
      () => 0,
      async () => {},
    );
    should([...((await feed.answered()).get(CARD as never) ?? [])]).eql([ENTRY]);
  });
});

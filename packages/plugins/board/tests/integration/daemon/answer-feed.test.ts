import { describe, it } from 'bun:test';
import type { AskAnswerV2, AskId } from '@ferretry/core-asks/contract/v2';
import should from 'should';
import type { AnswersFile } from '../../../contract/index.ts';
import { AnswerFeed, type FeedOutcome, MAX_ANSWER_TRIES } from '../../../daemon/adapters/answer-feed.ts';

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

const logOf = (start: AnswersFile = { format: 1, cursor: null, retrying: null }) => {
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
  /** The kernel clock, which the test moves. */
  const clock = { ms: 1_000_000 };
  const feed = feedOf(pages);
  const recorded: string[] = [];
  return {
    ...feed,
    ...log,
    warnings,
    recorded,
    clock,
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
      ),
  };
};

describe('AnswerFeed drain (C1b)', () => {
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
    should(calls).equal(MAX_ANSWER_TRIES * 2);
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
});

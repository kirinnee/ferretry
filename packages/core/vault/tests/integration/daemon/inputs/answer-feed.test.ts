import { describe, expect, it } from 'bun:test';
import { type AskAnswerV2, type AskFull, answerCursor, type Page } from '@ferretry/core-asks/contract/v2';
import { InputAnswerFeed, type InputAnswerFeedPort } from '../../../../daemon/adapters/inputs/answer-feed.ts';

const AT = '2026-12-09T09:00:00.000Z';
const answer = (n: number, over: Partial<AskAnswerV2> = {}): AskAnswerV2 =>
  ({
    answerId: `an_${n.toString(16).padStart(24, '0')}`,
    ask: `A${String(n)}`,
    by: 'host',
    sequence: n,
    answer: { effect: 'dismiss' },
    at: AT,
    raiseKey: `vault.input:request${String(n)}`,
    ...over,
  }) as AskAnswerV2;

const page = (rows: readonly AskAnswerV2[], next: string | null = null): Page<AskAnswerV2> => ({
  v: 1,
  entity: 'answer',
  rows,
  next,
  version: 1,
  indexedAt: AT,
});

/** A feed over a fixed list of answers: `answers(scope, after)` serves what came after the cursor, `size` at a time. */
function world(
  all: readonly AskAnswerV2[],
  options: { size?: number; shown?: (ask: string) => AskFull | undefined } = {},
) {
  const dismissed: Array<[string, string]> = [];
  const reads: Array<string | undefined> = [];
  let cursor: string | undefined;
  const asked: string[] = [];
  const port: InputAnswerFeedPort = {
    answers: async (_scope, after) => {
      reads.push(after);
      const rest = all.filter(each => after === undefined || answerCursor(each) > after).slice(0, options.size ?? 100);
      const more = all.filter(each => after === undefined || answerCursor(each) > after).length > rest.length;
      return page(rest, more ? 'more' : null);
    },
    show: async ask => {
      asked.push(ask);
      return (options.shown ?? ((id: string) => ({ about: { kind: 'ferret', ref: `f-${id}` } }) as AskFull))(ask);
    },
  };
  const feed = new InputAnswerFeed(
    port,
    {
      read: async () => cursor,
      write: async next => {
        cursor = next;
      },
    },
    async (ferret, ask) => void dismissed.push([ferret, ask]),
  );
  return { feed, dismissed, reads, asked, cursor: () => cursor };
}

describe("the owner's dismissals of an input card", () => {
  it('ends the request of a card the OWNER dismissed, for the ferret the ask is about', async () => {
    const w = world([answer(1), answer(2, { by: 'device:phone' })]);
    await w.feed.drain();
    expect(w.dismissed).toEqual([
      ['f-A1', 'A1'],
      ['f-A2', 'A2'],
    ]);
  });

  it('acts only on the owner: a lead, a ferret or a plugin ends nothing', async () => {
    const w = world([answer(1, { by: 'a-lead' }), answer(2, { by: 'plugin-a' }), answer(3, { by: 'f1' })]);
    await w.feed.drain();
    expect(w.dismissed).toEqual([]);
    expect(w.asked).toEqual([]);
  });

  it("acts only on a dismissal: an approval, a choice or any other effect is not the card's", async () => {
    const w = world(
      (['approve', 'reject', 'choose', 'good', 'clarify', 'done', 'needs-info'] as const).map((effect, n) =>
        answer(n + 1, { answer: { effect } }),
      ),
    );
    await w.feed.drain();
    expect(w.dismissed).toEqual([]);
  });

  it("acts only on Vault's own cards: another raiser's key, or none, is not read", async () => {
    const w = world([
      answer(1, { raiseKey: 'accounts.phone-approval:1' }),
      answer(2, { raiseKey: undefined as never }),
      answer(3, { raiseKey: 'vault.input:' }),
    ]);
    await w.feed.drain();
    expect(w.dismissed).toEqual([]);
  });

  it('ends nothing for an ask that is gone, or that is not about a ferret', async () => {
    const gone = world([answer(1)], { shown: () => undefined });
    await gone.feed.drain();
    expect(gone.dismissed).toEqual([]);
    const machine = world([answer(1)], { shown: () => ({ about: { kind: 'machine' } }) as AskFull });
    await machine.feed.drain();
    expect(machine.dismissed).toEqual([]);
  });

  it('keeps a durable cursor: an answer is read once, however often the feed is drained', async () => {
    const w = world([answer(1), answer(2)]);
    await w.feed.drain();
    await w.feed.drain();
    expect(w.dismissed).toHaveLength(2);
    expect(w.cursor()).toBe(answerCursor(answer(2)));
    expect(w.reads).toEqual([undefined, answerCursor(answer(2))]);
  });

  it('reads every page, to the end', async () => {
    const w = world([answer(1), answer(2), answer(3)], { size: 2 });
    await w.feed.drain();
    expect(w.dismissed.map(([, ask]) => ask)).toEqual(['A1', 'A2', 'A3']);
  });

  it('stops a feed whose pages never move the cursor, however long it says there is more', async () => {
    let calls = 0;
    const feed = new InputAnswerFeed(
      {
        answers: async () => {
          calls += 1;
          return page([], 'forever');
        },
        show: async () => undefined,
      },
      { read: async () => undefined, write: async () => undefined },
      async () => undefined,
    );
    await feed.drain();
    expect(calls).toBe(1);
    // A page that keeps returning the very answer already read moves nothing either.
    let repeats = 0;
    const same = answer(1);
    const stuck = new InputAnswerFeed(
      {
        answers: async () => {
          repeats += 1;
          return page([same], 'more');
        },
        show: async () => undefined,
      },
      { read: async () => undefined, write: async () => undefined },
      async () => undefined,
    );
    await stuck.drain();
    expect(repeats).toBe(2);
  });

  it('stops at the answer whose handling failed, leaving the cursor before it so it is read again', async () => {
    let fail = true;
    const dismissed: string[] = [];
    let cursor: string | undefined;
    const feed = new InputAnswerFeed(
      {
        answers: async (_scope, after) =>
          page([answer(1), answer(2)].filter(each => after === undefined || answerCursor(each) > after)),
        show: async () => ({ about: { kind: 'ferret', ref: 'f1' } }) as AskFull,
      },
      {
        read: async () => cursor,
        write: async next => {
          cursor = next;
        },
      },
      async (_ferret, ask) => {
        if (ask === 'A2' && fail) throw new Error('vault is busy');
        dismissed.push(ask);
      },
    );
    await expect(feed.drain()).rejects.toThrow('vault is busy');
    expect(cursor).toBe(answerCursor(answer(1)));
    fail = false;
    await feed.drain();
    expect(dismissed).toEqual(['A1', 'A2']);
  });

  it('two wake-ups at once are one pass and one more after it', async () => {
    const w = world([answer(1)]);
    await Promise.all([w.feed.drain(), w.feed.drain(), w.feed.drain()]);
    expect(w.dismissed).toHaveLength(1);
    expect(w.reads.length).toBeLessThanOrEqual(2);
  });
});

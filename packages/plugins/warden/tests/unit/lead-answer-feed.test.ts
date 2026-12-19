import { describe, expect, test } from 'bun:test';
import { recordCommittedDeclines } from '../../daemon/lib/lead-answer-feed.ts';
import { proposalKey, type MoveProposal } from '../../daemon/lib/move-proposal.ts';
import { answerCursor, parseAnswerCursor, type AskAnswerV2, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';

const proposal: MoveProposal = { sessionId: 'child', from: 'a', to: 'b', trigger: 'verdict', episode: 'v1' };
const answer = (sequence: number, fields: Partial<AskAnswerV2> = {}): AskAnswerV2 => ({
  answerId: `an_${String(sequence).padStart(24, '0')}` as AskAnswerV2['answerId'],
  ask: 'A1' as AskAnswerV2['ask'],
  by: 'host',
  sequence,
  answer: { effect: 'reject' },
  at: '2026-12-18T18:00:00.000Z' as AskAnswerV2['at'],
  raiseKey: proposalKey(proposal),
  ...fields,
});
const page = (rows: AskAnswerV2[], next: string | null = null) => ({
  v: 1 as const,
  entity: 'ask.answers' as const,
  rows,
  next,
  version: 1,
  indexedAt: '2026-12-18T18:00:00.000Z' as AskAnswerV2['at'],
});
/** A feed that serves `committed` in pages of `size`, cursored like Asks' own. */
const pagedFeed = (committed: () => AskAnswerV2[], size = 2): Pick<AsksApiV2, 'answers'> => ({
  answers: async (_scope, after) => {
    const rows = committed().filter(
      row => after === undefined || row.sequence > (parseAnswerCursor(after)?.sequence ?? 0),
    );
    const slice = rows.slice(0, size);
    return page(slice, rows.length > size ? answerCursor(slice.at(-1)!) : null);
  },
});
const memoryOf = () => {
  const state: { cursor: string | undefined } = { cursor: undefined };
  return {
    state,
    port: {
      read: async () => state.cursor,
      write: async (next: string) => {
        state.cursor = next;
      },
    },
  };
};

describe('committed owner rejection outbox', () => {
  test('only committed owner No is recorded; a failed record or cursor write is replayed from the durable feed', async () => {
    let cursor: string | undefined = 'seeded-empty';
    let committed: AskAnswerV2[] = [];
    const feed: Pick<AsksApiV2, 'answers'> = {
      answers: async (_scope, after) => page(committed.filter(row => after !== answerCursor(row))),
    };
    const memory = {
      read: async () => cursor,
      write: async (next: string) => {
        cursor = next;
      },
    };
    const calls: MoveProposal[] = [];
    const record = async (p: MoveProposal) => {
      calls.push(p);
      return true;
    };
    await recordCommittedDeclines(feed, memory, record);
    expect(calls).toEqual([]); // apply has not committed anything yet
    committed = [answer(1)];
    await recordCommittedDeclines(feed, memory, async () => false);
    expect(cursor).toBe('seeded-empty');
    await recordCommittedDeclines(feed, memory, record);
    expect(calls).toEqual([proposal]);
    await recordCommittedDeclines(feed, memory, record);
    expect(calls).toHaveLength(1);
  });

  test('other sources, non-owner answers and approvals are consumed without publishing a No', async () => {
    const rows = [
      answer(1, { raiseKey: undefined }),
      answer(2, { by: 'lead' }),
      answer(3, { answer: { effect: 'approve' } }),
    ];
    const feed = { answers: async () => ({ rows }) } as unknown as Pick<AsksApiV2, 'answers'>;
    const cursors: string[] = [];
    await recordCommittedDeclines(
      feed,
      {
        read: async () => 'seeded-empty',
        write: async cursor => {
          cursors.push(cursor);
        },
      },
      async () => {
        throw Error('not a committed owner No');
      },
    );
    expect(cursors).toEqual(rows.map(answerCursor));
  });
});

describe('the first run', () => {
  test('reports none of the owner rejections that were already on the feed, across every page', async () => {
    const history = [1, 2, 3, 4, 5].map(sequence => answer(sequence));
    const memory = memoryOf();
    const told: MoveProposal[] = [];
    const declined = async (p: MoveProposal) => (told.push(p), true);

    await recordCommittedDeclines(
      pagedFeed(() => history),
      memory.port,
      declined,
    );

    expect(told).toEqual([]);
    expect(memory.state.cursor).toBe(answerCursor(history[4]!));
    // The next drain starts after them: still nothing, and a No committed since is the only one told.
    await recordCommittedDeclines(
      pagedFeed(() => history),
      memory.port,
      declined,
    );
    expect(told).toEqual([]);
    const fresh = [...history, answer(6)];
    await recordCommittedDeclines(
      pagedFeed(() => fresh),
      memory.port,
      declined,
    );
    expect(told).toEqual([proposal]);
    expect(memory.state.cursor).toBe(answerCursor(fresh[5]!));
  });

  test('an empty feed is still a first run that has happened: the first No after it is told', async () => {
    let committed: AskAnswerV2[] = [];
    const memory = memoryOf();
    const told: MoveProposal[] = [];
    const declined = async (p: MoveProposal) => (told.push(p), true);

    await recordCommittedDeclines(
      pagedFeed(() => committed),
      memory.port,
      declined,
    );
    expect(memory.state.cursor).toBe('seeded-empty');
    committed = [answer(1)];
    await recordCommittedDeclines(
      pagedFeed(() => committed),
      memory.port,
      declined,
    );

    expect(told).toEqual([proposal]);
  });
});

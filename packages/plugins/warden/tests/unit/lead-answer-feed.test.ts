import { describe, expect, test } from 'bun:test';
import { recordCommittedDeclines } from '../../daemon/lib/lead-answer-feed.ts';
import { proposalKey, type MoveProposal } from '../../daemon/lib/move-proposal.ts';
import { answerCursor, type AskAnswerV2, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';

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
describe('committed owner rejection outbox', () => {
  test('only committed owner No is recorded; a failed record or cursor write is replayed from the durable feed', async () => {
    let cursor: string | undefined;
    let committed: AskAnswerV2[] = [];
    const feed: Pick<AsksApiV2, 'answers'> = {
      answers: async (_scope, after) => ({
        v: 1,
        entity: 'ask.answers',
        rows: committed.filter(row => after !== answerCursor(row)),
        next: null,
        version: 1,
        indexedAt: '2026-12-18T18:00:00.000Z' as AskAnswerV2['at'],
      }),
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
    expect(cursor).toBeUndefined();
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
        read: async () => undefined,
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

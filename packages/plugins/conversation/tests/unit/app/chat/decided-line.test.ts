import { describe, expect, it } from 'bun:test';
import { decidedLine } from '../../../../app/chat/decided-line.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import { ferretryFeatureOf } from '../../../../app/composer/ferretry-sender.ts';

const YES =
  'The owner approved the spec of &F1 (version 1): go on with it. When it is built and checked, finish it with `fy task stage F1 built`.';
const send = (over: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'tell:board:spec-answer-7',
  acceptedAt: '2026-12-30T12:00:00.000Z',
  message: YES,
  attachmentIds: [],
  fate: 'delivered',
  ...over,
});
const read = (over: Partial<LedgerSendRecord> = {}) => [decidedLine(send(over)), ferretryFeatureOf(send(over))];

describe('a line Ferretry worded for the owner', () => {
  it('a decision is theirs, in their words', () => {
    expect(read()).toEqual(['You approved the plan of &F1', undefined]);
    expect(
      read({ message: 'The owner parked &F1 for now: do not go on with it. They wrote with it:\n> First\n> rain' }),
    ).toEqual(['You put &F1 aside for now:\n\nFirst\nrain', undefined]);
    expect(
      read({
        message: 'The owner wrote 2 comments on the design of &F1 (version 3). What shall change\n1. &F1/start: red',
      }),
    ).toEqual(['You wrote 2 comments on the design of &F1', undefined]);
    expect(read({ message: 'The owner wants changes to the spec of &F1 (version 1): but the end is cut' })).toEqual([
      'You asked for changes to the plan of &F1',
      undefined,
    ]);
  });

  it('anything else is a line of the Agenda, never on their side', () => {
    expect(read({ message: 'The task &F1 waits for its merge.' })).toEqual([undefined, 'Agenda']);
    expect(read({ sendId: 'tell:asks:closed-T4', message: 'The owner closed ^T4.' })).toEqual([undefined, 'Agenda']);
    expect(read({ sendId: 'tell:asks:x' })).toEqual([undefined, 'Agenda']);
  });

  it('the id says whose it is, never the words: the same sentence typed, or from a ferret, stays as it was', () => {
    expect(read({ sendId: 'send-1' })).toEqual([undefined, undefined]);
    expect(read({ from: 'f-wren' })).toEqual([undefined, undefined]);
    expect(read({ sendId: 'send-1', by: { kind: 'ferretry', feature: 'Board' } })).toEqual([undefined, 'Board']);
    expect([decidedLine(undefined), ferretryFeatureOf(undefined)]).toEqual([undefined, undefined]);
  });
});

import { describe, expect, test } from 'bun:test';
import { queuedMessageInstruction, turnFileInstruction } from '@ferretry/plugin-conversation/contract';
import type { Task } from '../../../contract/index.ts';
import { ConversationLedger } from '../../../daemon/adapters/owner-said.ts';
import { workTask } from '../../support/work.ts';

/** Conversation's ledger with these rows; his words are the messages the ledger says a person sent, as the real reader answers. */
type Row = {
  message: string;
  sendId?: string;
  at?: string;
  senderKind?: string;
  from?: string;
  by?: unknown;
  turn?: number;
};
const ledger = (rows: readonly Row[], answers: readonly string[] = []) => {
  const sends = rows.map((row, index) => ({
    v: 1,
    sendId: row.sendId ?? `send-${String(index)}`,
    acceptedAt: row.at ?? '2026-12-24T12:00:00.000Z',
    senderKind: 'human',
    ...row,
  }));
  const words = sends.filter(sent => sent.senderKind === 'human').map(sent => sent.message);
  return new ConversationLedger(
    () =>
      ({
        sends: async () => ({ sends }),
        ownerWords: async () => ({ ok: true, value: { v: 1, ferret: 'f1', words } }),
      }) as never,
    { to: async () => answers },
  );
};
const task = (text = 'Show the time first on the small cards'): Task =>
  ({ ...workTask({ stage: 'triage' }), createdAt: '2026-12-24T11:00:00.000Z', ask: { text } }) as unknown as Task;
const GO = 'just do it, no plan';

describe('what the owner wrote about a task', () => {
  test('his own message since the task was made, and the one it was made from', async () => {
    expect(await ledger([{ message: GO }]).ownerOn('f1', task())).toEqual([GO]);
    const old = { at: '2026-12-24T10:00:00.000Z' };
    expect(await ledger([{ message: GO, ...old }]).ownerOn('f1', task())).toEqual([]);
    const wish = `Show the time first on the small cards. ${GO}`;
    expect(await ledger([{ message: wish, ...old }]).ownerOn('f1', task())).toEqual([wish]);
    // A ferret's one word hides nothing of his.
    const both = [
      { message: wish, ...old },
      { message: 'time', senderKind: 'agent', from: 'h1' },
    ];
    expect(await ledger(both).ownerOn('f1', task())).toEqual([wish]);
  });

  test('for this task alone: the message it was made from, one that names it, and his answers on an item about it', async () => {
    const wish = 'On #T20: show the time first on the small cards';
    const rows = [
      { message: wish, at: '2026-12-24T10:00:00.000Z' },
      { message: 'On #T21: make the door wider' },
      { message: '&F1 goes on #T22' },
      { message: '&F12 goes on #T23' },
      { message: '&F1 goes on #T24', senderKind: 'agent', from: 'h1' },
    ];
    expect(await ledger(rows, ['Put it on #T25']).ownerFor('f1', task())).toEqual([
      '&F1 goes on #T22',
      wish,
      'Put it on #T25',
    ]);
    // Sent while the task was made already: it is the same wish.
    expect(await ledger([{ message: wish }]).ownerFor('f1', task())).toEqual([wish]);
  });

  test('an answer Asks delivered is never his message: its title and its questions are the ferret’s words', async () => {
    const answer = `The owner answered ^A4 (${GO}?): Write a plan`;
    for (const sendId of ['deliver:a1', 'tell:f1:s1', 'work-next:F1:3', 'work-lead:F1:3'])
      expect(await ledger([{ message: answer, sendId, by: { kind: 'owner' } }]).ownerOn('f1', task())).toEqual([]);
    expect(await ledger([{ message: answer, sendId: 'deliver:a1' }]).ownerOn('f1', task(answer))).toEqual([]);
    const about = `[re ^A4 «${GO}?»] Write a plan`;
    expect(await ledger([{ message: about }]).ownerOn('f1', task())).toEqual(['Write a plan']);
  });

  test('a ferret that repeats his old words does not make them new', async () => {
    const rows = [
      { message: GO, at: '2026-12-24T10:00:00.000Z' },
      { message: `he said: ${GO}`, senderKind: 'agent', from: 'h1' },
    ];
    expect(await ledger(rows).ownerOn('f1', task())).toEqual([]);
  });

  test('his short words count although a message of the Board holds them too', async () => {
    const rows = [
      {
        message: 'You changed files, but &F1 has no plan the owner said yes to',
        sendId: 'board-built-first-F1-before-1',
      },
      { message: 'no plan' },
    ];
    expect(await ledger(rows).ownerOn('f1', task())).toEqual(['no plan']);
  });

  test('Conversation off is no "he said nothing"', async () => {
    await expect(new ConversationLedger(() => undefined).ownerOn('f1', task())).rejects.toThrow('cannot be read');
  });
});

describe('an opener that only points at a file', () => {
  const PREFIX = 'board-built-first-F1-before-';
  const rows = [
    { message: 'long', sendId: `${PREFIX}1`, turn: 4 },
    { message: 'other', sendId: 'send-x', turn: 5 },
  ];
  const turnFile = (turn: string) => turnFileInstruction(`/state/turns/turn-${turn}.md`);
  test.each([
    ['our turn file', turnFile('004'), true],
    ['another turn file', turnFile('005'), false],
    ['our queued file', queuedMessageInstruction(`/state/channel/queued-${PREFIX}2.md`), true],
    ['another queued file', queuedMessageInstruction('/state/channel/queued-send-x.md'), false],
    ['a sentence', 'go on', false],
  ])('%s', async (_name, opener, expected) => {
    expect(await ledger(rows).pointsAt('f1', opener, PREFIX)).toBe(expected);
  });
});

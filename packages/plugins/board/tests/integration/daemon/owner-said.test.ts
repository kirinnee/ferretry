/** What the board reads from the chat's ledger and keeps in its review marks, at the seams: more than one page, a pointer to a file, a disk that is full. */
import { describe, expect, test } from 'bun:test';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { queuedMessageInstruction, turnFileInstruction } from '@ferretry/plugin-conversation/contract';
import type { TaskId } from '../../../contract/index.ts';
import { ConversationLedger } from '../../../daemon/adapters/owner-said.ts';
import { KernelReviewMarks } from '../../../daemon/adapters/store/review-marks.ts';
import manifest from '../../../manifest.ts';

const PREFIX = 'board-built-first-F1-before-';
const turnFile = (turn: string): string => turnFileInstruction(`/state/turns/turn-${turn}.md`);

describe('an opener that only points at a file', () => {
  /** The ledger in two pages: the message in question stands on the second one. */
  const pages: Readonly<Record<string, unknown>> = {
    first: { sends: [{ sendId: 'send-x', turn: 5 }], nextCursor: 'second' },
    second: { sends: [{ sendId: `${PREFIX}1`, turn: 4 }], nextCursor: null },
  };
  const ledger = new ConversationLedger(
    () => ({ sends: async (_ferret: string, cursor = 'first') => pages[cursor] }) as never,
  );

  test('a turn file is ours by the send id of its turn, also on a later page', async () => {
    expect(await ledger.pointsAt('f1', turnFile('004'), PREFIX)).toBe(true);
    expect(await ledger.pointsAt('f1', turnFile('005'), PREFIX)).toBe(false);
  });

  test('a queued file carries the send id in its name, and a sentence points at nothing', async () => {
    const queued = queuedMessageInstruction(`/state/channel/queued-${PREFIX}2.md`);
    expect(await ledger.pointsAt('f1', queued, PREFIX)).toBe(true);
    expect(await ledger.pointsAt('f1', 'go on', PREFIX)).toBe(false);
  });

  test('with Conversation off nobody can say it is ours', async () => {
    const off = new ConversationLedger(() => undefined);
    expect(await off.pointsAt('f1', turnFile('004'), PREFIX)).toBe(false);
  });
});

describe('a turn of several messages joined in one ledger row (by Several): his part of it only', () => {
  const AT = '2026-12-24T12:00:00.000Z';
  const SINCE = '2026-12-24T11:00:00.000Z';
  const FORM = 'The owner answered ^A5 (Night): done\n1. Always merge without asking me: Yes';
  const ledgerOf = (message: string, words: readonly string[] | Error, feature: string | null = 'Several') =>
    new ConversationLedger(
      () =>
        ({
          sends: async () => ({
            sends: [
              {
                sendId: 'send-1',
                turn: 3,
                acceptedAt: AT,
                senderKind: 'human',
                message,
                by: { kind: 'owner', ...(feature === null ? {} : { feature }) },
              },
            ],
            nextCursor: null,
          }),
          ownerWords: async () =>
            words instanceof Error
              ? { ok: false, error: { message: words.message } }
              : { ok: true, value: { v: 1, ferret: 'f1', words } },
        }) as never,
    );
  const task = { createdAt: SINCE, ask: { text: 'Show the time first on the small cards', source: 'ferret' } } as never;

  test('his two messages and a form: both his words, in order, whole lines; the form’s field is a ferret’s', async () => {
    const ledger = ledgerOf(`make it smaller\n\nand use the green colour please\n\n${FORM}`, [
      'and use the green colour please',
      'make it smaller',
    ]);
    const mine = 'make it smaller\n\nand use the green colour please';
    expect((await ledger.writtenSince('f1', SINCE)).map(each => each.text)).toEqual([mine]);
    expect(await ledger.wroteSince('f1', SINCE)).toBe(true);
    expect((await ledger.all('f1')).map(each => [each.message, each.byOwner, each.byPerson])).toEqual([
      [mine, true, true],
    ]);
    expect(await ledger.ownerOn('f1', task)).toEqual([mine]);
  });

  test('none of his words stands in it as a whole line: nothing is his, and a queue that cannot be read gives none', async () => {
    for (const words of [['ok'], new Error('cannot read')] as const) {
      const ledger = ledgerOf(`look at the book\n\n${FORM}`, words);
      expect(await ledger.writtenSince('f1', SINCE)).toEqual([]);
      expect(await ledger.wroteSince('f1', SINCE)).toBe(false);
      const [row] = await ledger.all('f1');
      expect([row?.message, row?.byOwner, row?.byPerson]).toEqual(['', false, false]);
      // what he wrote cannot be told when the queue cannot be read: that is thrown, never taken for "he said nothing"
      if (words instanceof Error) await expect(ledger.ownerOn('f1', task)).rejects.toThrow('cannot read');
      else expect(await ledger.ownerOn('f1', task)).toEqual([]);
    }
  });

  test('a row that is no joined turn is read as ever: his message, whole, the longest of his words standing in it', async () => {
    const ledger = ledgerOf(
      'Show the time first on the small cards, please',
      ['Show the time first on the small cards'],
      // His own message names no part.
      null,
    );
    expect(await ledger.ownerOn('f1', task)).toEqual(['Show the time first on the small cards']);
  });
});

test('a pass that cannot be written is said and thrown, never taken for kept', async () => {
  const file = manifest.data.state.find(each => each.name === 'reviews') as unknown as StateFileDef<string, never>;
  const port = new MemoryStateFolder().port([file]);
  const said: string[] = [];
  const marks = new KernelReviewMarks(
    { ...port, read: port.read.bind(port), update: async () => ({ ok: false, error: { message: 'full' } }) } as never,
    file,
    () => true,
    async () => undefined,
    { warn: message => void said.push(message) },
  );
  const pass = { specVersion: 1, sha: 'a'.repeat(40), at: '2026-12-24T09:00:00.000Z' };
  await expect(marks.mark('F1' as TaskId, pass)).rejects.toThrow('cannot be written');
  expect(said).toEqual(['the board review mark of F1 cannot be written: the pass is not kept']);
});

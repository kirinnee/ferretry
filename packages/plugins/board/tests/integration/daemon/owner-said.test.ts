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

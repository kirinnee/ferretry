import { describe, expect, test } from 'bun:test';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { state as kernelState } from '@ferretry/kernel/host';
import { CONVERSATION_STATE, OUTBOX_STATE } from '../../../contract/index.ts';
import { OwedLogs, SENT_READ_BYTES } from '../../../daemon/delivery/adapters/owed-logs.ts';

const ME = 'f1' as FerretId;
const START = Date.parse('2027-01-01T00:00:00.000Z');
const at = (minute: number): string => new Date(START + minute * 60_000).toISOString();
const letter = (from: string, minute: number): QueuedMessage => ({
  v: 1,
  id: `${from}-${minute}`,
  sender: 'agent',
  from,
  label: 'action',
  text: 'x',
  attachmentIds: [],
  enqueuedAt: at(minute) as never,
  state: 'read',
  stateAt: at(minute) as never,
  revision: 1,
});
const world = () =>
  kernelState.createStatePort({
    home: '/home/fy',
    pluginId: 'conversation',
    files: CONVERSATION_STATE,
    fs: kernelState.createMemoryHostFs(),
  });

describe('whom a ferret may owe a word, out of the kept log', () => {
  test('a ferret that never sent anything owes every letter', async () => {
    const logs = new OwedLogs(world(), async () => [letter('a', 1)]);
    expect(await logs.owed(ME)).toMatchObject({ owed: [{ from: 'a', letters: 1 }] });
  });

  test('a log over many bites, with a message longer than a bite, is read to its end', async () => {
    const state = world();
    const sent = (to: string, minute: number, size: number) => ({ at: at(minute), to, message: 'm'.repeat(size) });
    await state.append<unknown>(OUTBOX_STATE, sent('a', 5, 700_000), ME);
    for (let minute = 10; minute < 40; minute += 1)
      await state.append<unknown>(OUTBOX_STATE, sent('b', minute, 30_000), ME);
    await state.append<unknown>(OUTBOX_STATE, sent('c', 50, 10), ME);
    const logs = new OwedLogs(state, async () => [letter('a', 1), letter('b', 60), letter('c', 49), letter('d', 2)]);
    const { owed, since } = await logs.owed(ME);
    expect(owed.map(({ from }) => from)).toEqual(['d', 'b']);
    expect(since).toBeUndefined();
  });

  test('of a log longer than is read, it is said from when on it holds, and 5,000 letters are answered fast', async () => {
    const state = world();
    const each = 200_000;
    const lines = Math.ceil((SENT_READ_BYTES * 1.5) / each);
    for (let minute = 0; minute < lines; minute += 1)
      await state.append<unknown>(OUTBOX_STATE, { at: at(minute), to: 'a', message: 'm'.repeat(each) }, ME);
    const letters = Array.from({ length: 5_000 }, (_, n) => letter(`s${n % 50}`, 1_000 + n));
    const logs = new OwedLogs(state, async () => [letter('old', 1), ...letters]);
    const began = performance.now();
    const { owed, since } = await logs.owed(ME);
    expect(performance.now() - began).toBeLessThan(1_500);
    expect(Date.parse(since ?? '')).toBeGreaterThan(START);
    expect(owed).toHaveLength(50);
    expect(owed.every(({ letters: open }) => open === 100)).toBe(true);
  });
});

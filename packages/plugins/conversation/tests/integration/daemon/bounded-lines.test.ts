import { describe, expect, test } from 'bun:test';
import { state as kernelState } from '@ferretry/kernel/host';
import { instantFromEpochMs } from '@ferretry/std';
import { CONVERSATION_STATE, INBOX_STATE, SENDS_STATE } from '../../../contract/index.ts';
import { StateSendChannel, StateSendLedger } from '../../../daemon/delivery/adapters/index.ts';
import { parseSessionId } from '../../../daemon/seams/ferret-id.ts';
import type { SendRecord } from '../../../daemon/seams/ledger-types.ts';

const f1 = parseSessionId('f1');
const clock = { now: () => instantFromEpochMs(1_794_052_800_000) };
const MIB = 1024 * 1024;

/** The kernel's own state port over a memory disk: it refuses a record over 1 MiB, as the real one does. */
const realPort = () =>
  kernelState.createStatePort({
    home: '/home/fy',
    pluginId: 'conversation',
    files: CONVERSATION_STATE,
    fs: kernelState.createMemoryHostFs(),
  });

describe('a ledger row and an inbox line of a message over the record cap', () => {
  test('should keep a preview in the send row, and leave a small message whole', async () => {
    const state = realPort();
    const ledger = new StateSendLedger(state, clock);
    const text = `paste:${'q'.repeat(3 * MIB)}`;
    const row = {
      sendId: 's1',
      path: 'turn-file',
      fate: 'accepted',
      message: text,
      matchText: 'pointer',
    } as unknown as SendRecord;

    expect((await ledger.accept(f1, row)).created).toBe(true);
    await ledger.accept(f1, { ...row, sendId: 's2', message: 'hello' });
    await ledger.settle(f1, 's1', { fate: 'delivered' } as never);

    const rows = new Map((await ledger.list(f1)).map(entry => [entry.sendId, entry]));
    expect(rows.get('s1')?.fate).toBe('delivered');
    expect(rows.get('s1')?.message.startsWith('paste:qqq')).toBe(true);
    expect(rows.get('s1')?.message.length).toBeLessThan(1_000);
    expect(rows.get('s1')?.matchText).toBe('pointer');
    expect(rows.get('s2')?.message).toBe('hello');
    const lines: unknown[] = [];
    for await (const line of state.lines<unknown>(SENDS_STATE, 'f1')) lines.push(line);
    expect(lines).toHaveLength(3);
  });

  test('should keep a preview in the inbox line', async () => {
    const state = realPort();
    await new StateSendChannel(state).recordInbound(f1, {
      at: clock.now(),
      message: `paste:${'q'.repeat(3 * MIB)}`,
      turn: 4,
    });

    const lines: { message: string; turn: number }[] = [];
    for await (const line of state.lines<unknown>(INBOX_STATE, 'f1'))
      lines.push(line as { message: string; turn: number });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.turn).toBe(4);
    expect(lines[0]?.message.startsWith('paste:qqq')).toBe(true);
    expect(lines[0]?.message.length).toBeLessThan(1_000);
  });
});

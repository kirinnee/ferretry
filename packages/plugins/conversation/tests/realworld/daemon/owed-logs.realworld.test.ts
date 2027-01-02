// Realworld: asserts wall-clock speed; the outcome depends on the machine, not the code.
import { expect, test } from 'bun:test';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { state as kernelState } from '@ferretry/kernel/host';
import { CONVERSATION_STATE, OUTBOX_STATE } from '../../../contract/index.ts';
import { OwedLogs, SENT_READ_BYTES } from '../../../daemon/delivery/adapters/owed-logs.ts';

const ME = 'f1' as FerretId;
const at = (minute: number) => new Date(Date.UTC(2027, 0, 1) + minute * 60_000).toISOString();

test('whom a ferret may owe a word is known in time for a map, and holds nobody up, with 5,000 letters and a long log', async () => {
  const state = kernelState.createStatePort({
    home: '/home/fy',
    pluginId: 'conversation',
    files: CONVERSATION_STATE,
    fs: kernelState.createMemoryHostFs(),
  });
  const line = { to: 'a', message: 'm'.repeat(4_000) };
  const count = Math.ceil((SENT_READ_BYTES * 1.2) / 4_000);
  await state.appendAll<unknown>(
    OUTBOX_STATE,
    Array.from({ length: count }, (_, minute) => ({ ...line, at: at(minute) })),
    ME,
  );
  const letters = Array.from(
    { length: 5_000 },
    (_, n): QueuedMessage => ({
      v: 1,
      id: `m${n}`,
      sender: 'agent',
      from: `s${n % 50}`,
      label: 'action',
      text: 'which sha do I read',
      attachmentIds: [],
      enqueuedAt: at(count + n) as never,
      state: 'read',
      stateAt: at(count + n) as never,
      revision: 1,
    }),
  );
  const logs = new OwedLogs(state, async () => letters);
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 1);
  const began = performance.now();
  const { owed } = await logs.owed(ME);
  const took = performance.now() - began;
  clearInterval(beat);
  expect(owed).toHaveLength(50);
  console.info(`OWED took ${took.toFixed(0)} ms, longest pause ${longest.toFixed(0)} ms`);
  // A map waits 1.8 s for each owner of records.
  expect(took).toBeLessThan(1_800);
  expect(longest).toBeLessThan(250);
}, 60_000);

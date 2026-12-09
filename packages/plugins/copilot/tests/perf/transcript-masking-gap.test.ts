/**
 * CORE-4c-3 (perf tier): a Copilot session's events file is masked without holding the main thread over 60 ms. Cap: the
 * events file is read up to 64 MiB (session-store.ts); the worst text here is 8 MiB. The stand-in scope holds the thread as the
 * Vault's sync `text` does; see `../support/masking-stand-in.ts`.
 */
import { expect, test } from 'bun:test';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { sessionStore } from '../../daemon/adapters/session-store.ts';
import { maxGapOf, SECRET, standIn } from '../support/masking-stand-in.ts';

const SESSION = '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b';

test('a session with one 8 MiB message: max gap under 60 ms, and the sync text is never asked for it', async () => {
  const gauge = { big: 0, sliced: 0 };
  const body = `${JSON.stringify({
    id: 'e1',
    type: 'user.message',
    timestamp: '2026-11-28T08:00:01.000Z',
    data: { content: `${SECRET} ${'y'.repeat(8 * 1024 * 1024)}` },
  })}\n`;
  const home = {
    resolve: (path: string) => ({ ok: true, value: path }),
    lstat: async () => ({ kind: 'file' }),
    readText: async () => body,
  };
  const kernel = {
    roots: { root: () => home },
    state: { read: async () => ({ ok: true, value: { format: 1, session: SESSION } }) },
    clock: { nowMs: () => 1, sleep: async () => undefined },
    redaction: standIn(gauge, true),
  } as unknown as Pick<KernelPorts, 'roots' | 'state' | 'clock' | 'redaction'>;
  const store = sessionStore(kernel);
  await store.transcript.read('f1' as FerretId); // warm

  const maxGap = await maxGapOf(async () => await store.transcript.read('f1' as FerretId));

  console.log(`copilot transcript 8 MiB message: max gap ${maxGap.toFixed(1)} ms`);
  expect(gauge.big).toBe(0);
  expect(maxGap).toBeLessThan(60);
}, 60_000);

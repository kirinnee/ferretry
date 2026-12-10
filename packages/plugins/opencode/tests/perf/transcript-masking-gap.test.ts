/**
 * CORE-4c-3 (perf tier): an OpenCode session export is masked without holding the main thread over 60 ms. Cap: the export
 * is read up to 64 MiB (session-store.ts); the worst text here is 2 MiB because the export's own `JSON.parse` is the reader's
 * and outside this row. The stand-in scope holds the thread as the Vault's sync `text` does; see `../support/masking-stand-in.ts`.
 */
import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import type { FencedPath, FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { sessionStore } from '../../daemon/adapters/session-store.ts';
import { maxGapOf, SECRET, standIn } from '../support/masking-stand-in.ts';

test('a session with one 2 MiB message: max gap under 60 ms, and the sync text is never asked for it', async () => {
  const raw = JSON.parse(await readFile(new URL('../fixtures/spike/export-after.json', import.meta.url), 'utf8'));
  const gauge = { big: 0, sliced: 0 };
  const exported = JSON.stringify({
    ...raw,
    messages: [{ ...raw.messages[0], text: `${SECRET} ${'y'.repeat(2 * 1024 * 1024)}` }, ...raw.messages.slice(1)],
  });
  const kernel = {
    spawn: {
      runBytes: async () => ({
        exitCode: 0,
        timedOut: false,
        stdoutTruncated: false,
        stdout: new TextEncoder().encode(exported),
      }),
    },
    state: { read: async () => ({ ok: true, value: { format: 1, session: 'ses_spike_001' } }) },
    clock: { nowMs: () => 1, sleep: async () => undefined },
    redaction: standIn(gauge, true),
  } as unknown as Pick<KernelPorts, 'spawn' | 'state' | 'clock' | 'redaction'>;
  const store = sessionStore(
    kernel,
    async () => '/home/f1' as FencedPath,
    async () => '/fake/opencode',
  );
  await store.transcript.read('f1' as FerretId); // warm

  const maxGap = await maxGapOf(async () => await store.transcript.read('f1' as FerretId));

  console.log(`opencode transcript 2 MiB message: max gap ${maxGap.toFixed(1)} ms`);
  expect(gauge.big).toBe(0);
  expect(maxGap).toBeLessThan(60);
}, 60_000);

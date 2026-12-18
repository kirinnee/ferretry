/**
 * CORE-4c-3 (perf tier): dsh transcript entries are masked without holding the main thread over 60 ms. Cap: the runner keeps
 * a bounded window of records, each output up to 256 KiB (harness.ts WINDOW 5000; acp transcript). The worst case here is 8
 * records of 256 KiB. The stand-in scope holds the thread as the Vault's sync `text` does; see `../support/masking-stand-in.ts`.
 */
import { expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { AcpApi, AcpRecord } from '@ferretry/plugin-acp/contract';
import { dshHarness } from '../../daemon/harness.ts';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { SECRET, standIn } from '../support/masking-stand-in.ts';

test('8 tool outputs of 256 KiB: p99 gap under 60 ms, and the sync text is never asked for them', async () => {
  const gauge = { big: 0, sliced: 0 };
  const records: AcpRecord[] = Array.from({ length: 8 }, (_, index) => ({
    v: 1,
    at: `2026-12-02T09:00:${String(index).padStart(2, '0')}.000Z`,
    kind: 'tool-update',
    id: `t${String(index)}`,
    status: 'completed',
    output: `${SECRET} ${'y'.repeat(256 * 1024)}`,
  })) as AcpRecord[];
  const acp = { records: async (_ferret: string, limit: number) => records.slice(-limit) } as unknown as AcpApi;
  const harness = dshHarness(
    { redaction: standIn(gauge, true) } as unknown as KernelPorts,
    () => ({}) as never,
    () => acp,
  );
  await harness.transcript.read('f1' as never); // warm

  const { gaps } = await gapsOfRepeated(async () => await harness.transcript.read('f1' as never));

  console.log(`dsh transcript 8 x 256 KiB outputs: ${describeGaps(gaps, 60)}`);
  expect(gauge.big).toBe(0);
  expect(holdProblems(gaps, 60)).toEqual([]);
}, 60_000);

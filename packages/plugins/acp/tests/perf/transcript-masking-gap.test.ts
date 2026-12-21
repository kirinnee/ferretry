import { realClock } from '../support/clock.ts';
/**
 * CORE-4c-3 (perf tier): appending an ACP record masks it without holding the main thread over 60 ms. Cap: a record up to
 * 8 MiB (transcripts.ts). The stand-in scope holds the thread as the Vault's sync `text` does; see `../support/masking-stand-in.ts`.
 */
import { expect, test } from 'bun:test';
import type { AcpRecord } from '../../contract/index.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { SECRET, standIn } from '../support/masking-stand-in.ts';

test('an 8 MiB record: p90 gap under 60 ms, and the sync text is never asked for it', async () => {
  const gauge = { big: 0, sliced: 0 };
  const written: unknown[] = [];
  const files = new TranscriptFiles(
    realClock,
    { append: async (_file: unknown, entry: unknown) => void written.push(entry) } as never,
    standIn(gauge, true),
  );
  const record = {
    v: 1,
    at: 'then',
    kind: 'tool',
    title: `curl ${SECRET}`,
    input: { nested: [`${SECRET} ${'y'.repeat(8 * 1024 * 1024)}`] },
  } as unknown as AcpRecord;

  const { gaps, runs } = await gapsOfRepeated(async () => await files.append('b', [record]));

  console.log(`acp transcript 8 MiB record: ${describeGaps(gaps, 60)}`);
  expect(written).toHaveLength(runs);
  expect(gauge.big).toBe(0);
  expect(holdProblems(gaps, 60)).toEqual([]);
}, 60_000);

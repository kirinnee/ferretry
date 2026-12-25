import { realClock } from '../support/clock.ts';
import { describe, expect, test } from 'bun:test';
import type { AcpRecord } from '../../contract/index.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { maskDeep, maskDeepAsync, scopeText } from '../../daemon/lib/scrub.ts';
import { type Gauge, MASKED, SECRET, standIn } from '../support/masking-stand-in.ts';

const tree = (filler: string) => ({
  v: 1,
  at: 'then',
  kind: 'tool',
  title: `curl ${SECRET}`,
  input: { header: SECRET, nested: [`${SECRET} ${filler}`, 3, null], [SECRET]: true },
});

describe('CORE-4c-3: the ACP masking calls go through the scope’s sliced textAsync', () => {
  test('maskDeepAsync answers what maskDeep answers on a planted secret (values and keys), the shape unchanged', async () => {
    const gauge: Gauge = { big: 0, sliced: 0 };
    const sync = await standIn(gauge, false).read(scope => maskDeep(tree('end'), scope.text));
    const sliced = await standIn(gauge, true).read(async scope => await maskDeepAsync(tree('end'), scopeText(scope)));
    expect(sliced).toEqual(sync);
    expect(JSON.stringify(sliced)).not.toContain(SECRET);
    expect(JSON.stringify(sliced)).toContain(MASKED);
  });

  test('a scope with no textAsync is asked through its text, with the same answer', async () => {
    const gauge: Gauge = { big: 0, sliced: 0 };
    const answer = await standIn(gauge, false).read(async scope => await maskDeepAsync(tree('x'), scopeText(scope)));
    expect(JSON.stringify(answer)).not.toContain(SECRET);
  });

  test('a record is appended masked, equal to the sync answer, and a large one never asks the sync text (cap: 8 MiB record, transcripts.ts)', async () => {
    const appended = (log: unknown[]) =>
      ({ append: async (_file: unknown, entry: unknown) => void log.push(entry) }) as never;
    const gauges = { sync: { big: 0, sliced: 0 }, sliced: { big: 0, sliced: 0 } };
    const before: unknown[] = [];
    const after: unknown[] = [];
    await new TranscriptFiles(realClock, appended(before), standIn(gauges.sync, false)).append('a', [
      tree('end') as AcpRecord,
    ]);
    await new TranscriptFiles(realClock, appended(after), standIn(gauges.sliced, true)).append('a', [
      tree('end') as AcpRecord,
    ]);
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toContain(SECRET);
    expect(gauges.sliced.sliced).toBeGreaterThan(0);

    await new TranscriptFiles(realClock, appended([]), standIn(gauges.sliced, true)).append('b', [
      tree('y'.repeat(256 * 1024)) as AcpRecord,
    ]);
    expect(gauges.sliced.big).toBe(0);
  });

  test('a masker that fails drops the records: nothing unmasked is written', async () => {
    const written: unknown[] = [];
    const files = new TranscriptFiles(
      realClock,
      { append: async (_f: unknown, entry: unknown) => void written.push(entry) } as never,
      {
        read: async () => {
          throw new Error('the vault is closed');
        },
      },
    );
    try {
      await files.append('a', [tree('x') as AcpRecord]);
      expect(written).toEqual([]);
    } finally {
      // A record the masker refused is HELD and tried again on the real clock (250 ms, 1 s, 4 s, 15 s, 30 s ...; the eighth try gives it up and the
      // gap record is tried at once, which arms a NEW 250 ms timer). Left alone, that chain outlives this test, and the retries it arms later are
      // armed inside whichever unit test is running then. `stop()` cancels the pending timer and no more tries are made.
      files.stop();
    }
  });
});

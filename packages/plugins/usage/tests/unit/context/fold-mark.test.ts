/**
 * WHERE A TRANSCRIPT IS: the file's name and its size from one look at the end of it, and nothing built. The live watch compares two
 * of these to say "the file moved"; a ferret whose file cannot be read has none.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { err, ok } from '@ferretry/std';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';

function reader(serve: (options: ContextEventsOptions) => { file: string; size: number } | undefined) {
  const asked: ContextEventsOptions[] = [];
  const reads = new FoldReads({
    events: async (_ferret, options) => {
      asked.push(options);
      const where = serve(options);
      if (where === undefined) return err({ code: 'not_found', message: 'no transcript yet' });
      return ok({
        v: 1,
        file: where.file,
        from: 0,
        end: 0,
        size: where.size,
        checkpoint: 'c',
        spendFromOffset: 0,
        events: [],
      });
    },
    store: { read: async () => undefined, write: async () => undefined },
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
    pageBytes: 1_000,
  });
  return { asked, mark: async () => await reads.mark('lead' as FerretId) };
}

describe('usage#0 the mark of a ferret transcript', () => {
  test('it is the file and its size, from a look that reads no text: a grown file is another mark, the same file the same one', async () => {
    let size = 100;
    const r = reader(() => ({ file: 'f1', size }));
    const first = await r.mark();
    expect(await r.mark()).toBe(first);
    size = 140;
    const grown = await r.mark();
    expect(grown).not.toBe(first);
    expect(grown).toBe(JSON.stringify(['f1', 140]));
    expect(r.asked.every(options => options.validateOnly === true && options.maxBytes === 1)).toBe(true);
  });

  test('a file that was replaced is another mark whatever its size', async () => {
    let file = 'f1';
    const r = reader(() => ({ file, size: 100 }));
    const before = await r.mark();
    file = 'f2';
    expect(await r.mark()).not.toBe(before);
  });

  test('a transcript that cannot be read has no mark', async () => {
    const r = reader(() => undefined);
    expect(await r.mark()).toBeUndefined();
  });
});

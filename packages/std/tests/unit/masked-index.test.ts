import { describe, expect, it } from 'bun:test';
import {
  INDEX_BATCH_BYTES,
  INDEX_BATCH_ITEMS,
  SLICE_CHARS,
  UNVERSIONED,
  fingerprintOf,
  indexBatchOf,
  maskWhole,
  readSliced,
} from '../../src/masked-index.ts';

describe('fingerprintOf', () => {
  it('should name the set of values the scope masks', () => {
    expect(fingerprintOf({ text: s => s, fingerprint: () => 'fp:1' })).toBe('fp:1');
  });

  it('should name a redactor that cannot say as unversioned', () => {
    expect(fingerprintOf({ text: s => s })).toBe(UNVERSIONED);
  });
});

describe('maskWhole', () => {
  const marker = (s: string): string => s.replaceAll('SECRET', '[masked]');

  it('should mask a long text asynchronously when the scope can, whole', async () => {
    const text = `${'x'.repeat(100_000)} SECRET`;
    const done = await maskWhole({ text: () => 'sync', textAsync: async s => marker(s) }, text);
    expect(done.endsWith('[masked]')).toBe(true);
  });

  it('should mask synchronously when the scope has no asynchronous mask', async () => {
    expect(await maskWhole({ text: marker }, 'a SECRET b')).toBe('a [masked] b');
  });

  it('should never hand back the raw text when the mask throws', async () => {
    const refuses = {
      text: (): string => {
        throw new Error('too large');
      },
    };
    await expect(maskWhole(refuses, 'a SECRET b')).rejects.toThrow('too large');
  });

  it('should leave an empty text empty without asking the vault', async () => {
    expect(await maskWhole({ text: () => 'never' }, '')).toBe('');
  });
});

describe('indexBatchOf', () => {
  it('should take at least the first row, however heavy', () => {
    expect(indexBatchOf([{ weight: INDEX_BATCH_BYTES * 4 }, { weight: 1 }])).toEqual([
      { weight: INDEX_BATCH_BYTES * 4 },
    ]);
  });

  it('should stop before the row that would pass the byte bound', () => {
    const rows = [{ weight: INDEX_BATCH_BYTES / 2 }, { weight: INDEX_BATCH_BYTES / 2 }, { weight: 1 }];
    expect(indexBatchOf(rows)).toEqual(rows.slice(0, 2));
  });

  it('should stop at the item bound', () => {
    const rows = Array.from({ length: INDEX_BATCH_ITEMS + 5 }, () => ({ weight: 1 }));
    expect(indexBatchOf(rows)).toHaveLength(INDEX_BATCH_ITEMS);
  });

  it('should take nothing from nothing', () => {
    expect(indexBatchOf([])).toEqual([]);
  });
});

describe('readSliced', () => {
  const store = (text: string) => {
    const calls: unknown[][] = [];
    const read = async (sql: string, params: readonly unknown[]): Promise<readonly { part: string | null }[]> => {
      calls.push([sql, ...params]);
      const start = params[0] as number;
      return [{ part: [...text].slice(start - 1, start - 1 + SLICE_CHARS).join('') }];
    };
    return { read, calls };
  };

  it('should read a text in slices and put it back together whole', async () => {
    const text = `${'漢'.repeat(SLICE_CHARS)}${'a'.repeat(SLICE_CHARS)}tail`;
    const { read, calls } = store(text);
    expect(await readSliced(read, 'r.body', 'FROM tasks r WHERE r.id = ?', ['F1'])).toBe(text);
    expect(calls).toHaveLength(3);
    expect(String(calls[0]?.[0])).toContain('substr(r.body, ?, ');
    expect(calls.map(call => call[1])).toEqual([1, 1 + SLICE_CHARS, 1 + 2 * SLICE_CHARS]);
  });

  it('should read a short text in one slice, and an empty one as empty', async () => {
    expect(await readSliced(store('short').read, 'r.body', 'FROM t', [])).toBe('short');
    expect(await readSliced(store('').read, 'r.body', 'FROM t', [])).toBe('');
  });

  it('should read a row that vanished, or a null, as empty', async () => {
    expect(await readSliced(async () => [], 'x', 'FROM t', [])).toBe('');
    expect(await readSliced(async () => [{ part: null }], 'x', 'FROM t', [])).toBe('');
  });
});

import { describe, expect, it } from 'bun:test';
import {
  INDEX_BATCH_BYTES,
  INDEX_BATCH_ITEMS,
  SLICE_BYTES,
  UNVERSIONED,
  indexBatchOf,
  maskForIndex,
  maskWhole,
  readSliced,
  savedVersionOf,
} from '../../src/masked-index.ts';

describe('savedVersionOf', () => {
  it('should name the saved secrets by the version the mask gives', async () => {
    expect(await savedVersionOf({ read: async fn => await fn({ text: s => s }), version: async () => 'v7' })).toBe(
      'v7',
    );
  });

  it('should name a redactor that cannot say as unversioned', async () => {
    expect(await savedVersionOf({ read: async fn => await fn({ text: s => s }) })).toBe(UNVERSIONED);
  });

  it('should refuse (fail closed) when the version cannot be read', async () => {
    const broken = {
      read: async (fn: (scope: { text(s: string): string }) => unknown) => await fn({ text: s => s }),
      version: async (): Promise<string> => {
        throw new Error('locked');
      },
    };
    await expect(savedVersionOf(broken as never)).rejects.toThrow('locked');
  });
});

describe('maskForIndex', () => {
  it('should make every C0 control a space but keep tab and newline, after masking', async () => {
    const scope = { text: (s: string) => s.replaceAll('SECRET', '[masked]') };
    const text = await maskForIndex(scope, 'a\u0000b\u0001c\u0002d\te\nf\rg\u001fh SECRET\u007fi');
    expect(text).toBe('a b c d\te\nf g h [masked]\u007fi');
  });

  it('should leave an empty text empty', async () => {
    expect(await maskForIndex({ text: () => 'never' }, '')).toBe('');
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
  /** A store that answers the slice statement the way SQLite does: the BYTES of the text from `start`, as hex (a NUL is a byte like any other). */
  const store = (text: string) => {
    const calls: unknown[][] = [];
    const bytes = Buffer.from(text, 'utf8');
    const read = async (sql: string, params: readonly unknown[]): Promise<readonly { part: string | null }[]> => {
      calls.push([sql, ...params]);
      const start = params[0] as number;
      return [{ part: bytes.subarray(start - 1, start - 1 + SLICE_BYTES).toString('hex') }];
    };
    return { read, calls };
  };

  it('should read a text in byte slices and put it back together whole, a character cut by a slice included', async () => {
    const text = `${'漢'.repeat(SLICE_BYTES)}${'a'.repeat(SLICE_BYTES)}tail`;
    const { read, calls } = store(text);
    expect(await readSliced(read, 'r.body', 'FROM tasks r WHERE r.id = ?', ['F1'])).toBe(text);
    expect(String(calls[0]?.[0])).toContain('hex(substr(CAST(r.body AS BLOB), ?, ');
    expect(calls.map(call => call[1])).toEqual(Array.from({ length: calls.length }, (_, at) => 1 + at * SLICE_BYTES));
  });

  it('should keep what follows a NUL', async () => {
    const text = `${'界'.repeat(30_000)}\u0000\nvisiblequartztail`;
    expect(await readSliced(store(text).read, 'r.body', 'FROM t', [])).toBe(text);
    expect(await readSliced(store('Before\u0000 visibleazalea').read, 'r.body', 'FROM t', [])).toBe(
      'Before\u0000 visibleazalea',
    );
  });

  it('should keep a leading byte order mark', async () => {
    expect(await readSliced(store('\ufeffbom').read, 'r.body', 'FROM t', [])).toBe('\ufeffbom');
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

import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { WordFiles } from '../../daemon/adapters/word-files.ts';

const damage = { file: 'words', reason: 'unparsable', sentence: 'the words of item A1 cannot be read' } as const;

const ok = <T>(value: T) => ({ ok: true as const, value });
const err = <E>(error: E) => ({ ok: false as const, error });

describe('a damaged file of words', () => {
  test('is said as damage, never read as "no words" and never written over', async () => {
    const files = new WordFiles({
      read: async () => err(damage),
      update: async () => err(damage),
    } as unknown as StatePort);
    const space = { kind: 'item', id: 'A1' } as const;
    for (const act of [files.read(space), files.update(space, words => words)])
      expect(
        await act.then(
          () => undefined,
          (error: { status: number; code: string }) => [error.status, error.code],
        ),
      ).toEqual([503, 'store_damaged']);
  });

  test('a place with no file has no words, and a file that stands there and says nothing is damaged', async () => {
    const files = (there: boolean) =>
      new WordFiles({
        read: async () => ok(undefined),
        version: async () => (there ? { size: 9, etag: 'e' } : undefined),
      } as unknown as StatePort);
    expect(await files(false).read({ kind: 'item', id: 'A1' })).toEqual([]);
    // The real port answers a damaged file so: nothing read, though the file stands there.
    await expect(files(true).read({ kind: 'item', id: 'A1' })).rejects.toMatchObject({
      status: 503,
      code: 'store_damaged',
    });
  });
});

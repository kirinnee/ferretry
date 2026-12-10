import { describe, expect, test } from 'bun:test';
import { ferretUnfinished } from '../../../../daemon/modules/purge.ts';
import type { FerretId } from '../../../../contract/index.ts';

/** `ferretUnfinished` (CORE-20): what a purge refuses on. The kernel's exactly-once store is asked by caller `ferret:<id>`. */
const fid = (id: string) => id as FerretId;

/** A ferret with no move in flight and no effect ledger: only the receipts can say it is in use. */
const idle = {
  state: { version: async () => undefined } as never,
  roots: {
    root: () => ({ resolve: () => ({ ok: true, value: 'effects' }), lstat: async () => undefined }),
  } as never,
};

describe('ferretUnfinished: the kernel receipts (CORE-6d)', () => {
  test('a pending or unknown receipt of that ferret is in use, asked by its caller name', async () => {
    const asked: string[] = [];
    const unfinished = ferretUnfinished({
      ...idle,
      receipts: async caller => {
        asked.push(caller);
        return 'a request of it was begun and never settled';
      },
    });
    expect(await unfinished(fid('aa-1'))).toBe('a request of it was begun and never settled');
    expect(asked).toEqual(['ferret:aa-1']);
  });

  test('nothing pending is not in use', async () => {
    const unfinished = ferretUnfinished({ ...idle, receipts: async () => undefined });
    expect(await unfinished(fid('aa-1'))).toBeUndefined();
  });
});

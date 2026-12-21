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
  test('another owner may refuse this purge before receipts or files are examined', async () => {
    let receipts = 0;
    const unfinished = ferretUnfinished({
      ...idle,
      uses: async id => (id === fid('aa-1') ? 'a message is prepared' : undefined),
      receipts: async () => {
        receipts += 1;
        return undefined;
      },
    });
    expect(await unfinished(fid('aa-1'))).toBe('a message is prepared');
    expect(receipts).toBe(0);
    expect(await unfinished(fid('bb-1'))).toBeUndefined();
    expect(receipts).toBe(1);
  });

  test('a broken owner check refuses this pass without retaining its answer for the next one', async () => {
    let broken = true;
    const unfinished = ferretUnfinished({
      ...idle,
      receipts: async () => undefined,
      uses: async () => {
        if (broken) throw new Error('invented failure');
        return undefined;
      },
    });
    expect(await unfinished(fid('aa-1'))).toBe('its unfinished work could not be checked');
    broken = false;
    expect(await unfinished(fid('aa-1'))).toBeUndefined();
  });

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

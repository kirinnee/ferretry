import { expect, test } from 'bun:test';
import type { FerretId } from '../../../../contract/index.ts';
import feature from '../../../../daemon/features/purge-read.feature.ts';

test('a completed purge is positive only after the index loaded and its commit succeeded', async () => {
  let purge: string | undefined;
  let committed = true;
  const read = feature.register({
    storeLoaded: Promise.resolve(),
    lineageFlush: async () => committed,
    registry: { lineage: { get: () => (purge === undefined ? undefined : { purge }) } },
  } as never).port.purgeDone;
  expect(await read('aa-1' as FerretId)).toBe(false);
  purge = 'started';
  expect(await read('aa-1' as FerretId)).toBe(false);
  purge = 'done';
  committed = false;
  expect(await read('aa-1' as FerretId)).toBeUndefined();
  committed = true;
  expect(await read('aa-1' as FerretId)).toBe(true);
});

test('an unreadable index or a failed commit answers unknown, never a deletion fact', async () => {
  for (const where of ['load', 'flush']) {
    const read = feature.register({
      storeLoaded: where === 'load' ? Promise.reject(new Error('invented load failure')) : Promise.resolve(),
      lineageFlush: async () => {
        throw new Error('invented commit failure');
      },
    } as never).port.purgeDone;
    expect(await read('aa-1' as FerretId)).toBeUndefined();
  }
});

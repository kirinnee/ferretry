import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { QUOTAS_STATE } from '../../contract/index.ts';
import { StateProviderQuotas } from '../../daemon/adapters/usage/provider-quota/state.ts';

test('quota storage restores a reading and readAt, handles missing state and preserves damaged files', async () => {
  const folder = new MemoryStateFolder();
  const store = new StateProviderQuotas(folder.port([QUOTAS_STATE]));
  expect(await store.read('login')).toBeUndefined();
  const at = instantFromEpochMs(0);
  const quota = {
    readAt: at,
    reading: { source: 'none' as const, via: 'unknown' as const, windows: [], exhausted: false, unverified: false, at },
  };
  await store.write('login', quota);
  expect(await new StateProviderQuotas(folder.port([QUOTAS_STATE])).read('login')).toEqual(quota);
  folder.plant(QUOTAS_STATE, 'damaged', 'login');
  expect(await store.read('login')).toBeUndefined();
  await store.write('login', quota);
  expect(folder.raw(QUOTAS_STATE, 'login')).toBe('damaged');
});

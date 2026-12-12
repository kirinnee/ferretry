import { expect, test } from 'bun:test';
import type { RuntimeCatalog, RuntimesApi } from '../../../contract/index.ts';
import { startableCatalog } from '../../../daemon/lib/service/startable-catalog.ts';
import { runtimeCatalog, runtimeView } from '../app/support/picker.ts';

const api = (
  resolved: (id: string) => { ok: true } | { ok: false; sentence: string },
): Pick<RuntimesApi, 'resolve'> => ({
  resolve: async id => resolved(id ?? '') as never,
});

const names = (catalog: RuntimeCatalog) =>
  catalog.runtimes.map(runtime => [runtime.name, runtime.launch.available ? 'ready' : runtime.launch.reason]);

test('a catalogue with nothing ready is answered as it is, without asking Runtimes', async () => {
  const catalog = runtimeCatalog(runtimeView({ wrapper: 'claude-a', launch: { available: false, reason: 'off' } }));
  const asked = api(() => {
    throw new Error('asked');
  });
  expect(await startableCatalog(catalog, asked)).toBe(catalog);
});

test('a runtime is ready only when a start would take it, and otherwise shows the start’s own reason', async () => {
  const catalog = runtimeCatalog(
    runtimeView({ wrapper: 'claude-a' }),
    runtimeView({ wrapper: 'claude-b' }),
    runtimeView({ wrapper: 'claude-c' }),
    runtimeView({ wrapper: 'claude-d', launch: { available: false, reason: 'already off' } }),
  );
  const answered = await startableCatalog(
    catalog,
    api(id =>
      id === 'claude-a' || id === 'claude-b'
        ? id === 'claude-a'
          ? { ok: true }
          : { ok: false, sentence: 'Login claude-you cannot be spent by claude-code' }
        : { ok: false, sentence: `no runtime ${id} exists on this machine` },
    ),
  );

  expect(names(answered)).toEqual([
    ['claude-a', 'ready'],
    ['claude-b', 'Login claude-you cannot be spent by claude-code'],
    ['claude-c', 'no runtime claude-c exists on this machine'],
    ['claude-d', 'already off'],
  ]);
});

test('a name that is not a runtime name is not ready, with a plain reason', async () => {
  const catalog = runtimeCatalog(runtimeView({ wrapper: 'Not A Name!' }));
  const answered = await startableCatalog(
    catalog,
    api(() => ({ ok: true })),
  );
  expect(names(answered)).toEqual([['Not A Name!', 'no runtime Not A Name! exists on this machine']]);
});

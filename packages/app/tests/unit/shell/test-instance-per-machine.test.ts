import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DaemonReachCache } from '../../../src/shell/every-daemon.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { tryBanner } from '../../../src/shell/try-banner.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/**
 * ONE APP, MANY MACHINES: whether a machine is a test instance (no passkey, red banner) is that machine's own answer on
 * `GET /v1/health`, never the app's build. The shell reads it per daemon, and a real machine beside a test one is unaffected.
 */

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const lists: DaemonList[] = [];
afterEach(() => {
  for (const daemons of lists.splice(0)) for (const paired of daemons.snapshot().daemons) daemons.remove(paired.daemon);
});

async function runtimeOf(
  healthBy: Record<string, Record<string, unknown>>,
  options: { readonly connect?: boolean } = {},
): Promise<ShellRuntime> {
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  lists.push(daemons);
  let port = 40245;
  for (const id of Object.keys(healthBy)) {
    daemons.add({ daemon: id, machine: id, deviceId: 'dev', address: `http://127.0.0.1:${port}` });
    port += 1;
  }
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    surfaces: CORE,
    daemons,
    connect: async paired =>
      new FakeTransport(request =>
        request.path === '/v1/plugins'
          ? json(inventoryOf(CORE))
          : json({ protocol: 1, version: '5.0.0', ...healthBy[paired.daemon] }),
      ),
  });
  if (options.connect === false) return runtime;
  for (const id of Object.keys(healthBy)) runtime.connection(id);
  await settle();
  return runtime;
}

describe('the test-instance kind is read per machine', () => {
  test('a try machine, a preview machine and a real machine in ONE app each answer for themselves', async () => {
    const runtime = await runtimeOf({
      'd-try': { testInstance: 'try', tryInstance: 3100 },
      'd-preview': { testInstance: 'preview' },
      'd-real': {},
    });
    expect(runtime.testInstanceOf('d-try')).toBe('try');
    expect(runtime.testInstanceOf('d-preview')).toBe('preview');
    expect(runtime.testInstanceOf('d-real')).toBeUndefined();
    expect(runtime.testInstanceOf('nobody')).toBeUndefined();
  });

  test('the banner follows the machine on screen: red for a test machine, nothing for a real one', async () => {
    const runtime = await runtimeOf({ 'd-preview': { testInstance: 'preview' }, 'd-real': {} });
    const bannerOf = (id: string) =>
      tryBanner({ kind: runtime.testInstanceOf(id), pullRequest: runtime.tryInstanceOf(id) });
    expect(bannerOf('d-preview')?.text).toBe('TEST INSTANCE · PREVIEW · no passkey');
    expect(bannerOf('d-real')).toBeUndefined();
  });

  test("a listener is told when a machine's health lands, so a screen that asked early redraws", async () => {
    const runtime = await runtimeOf({ 'd-try': { testInstance: 'try' } }, { connect: false });
    expect(runtime.testInstanceOf('d-try')).toBeUndefined();
    let heard = 0;
    const off = runtime.subscribe(() => (heard += 1));
    runtime.connection('d-try');
    await settle();
    off();
    expect(heard).toBeGreaterThan(0);
    expect(runtime.testInstanceOf('d-try')).toBe('try');
  });
});

describe('a plugin sees the test-instance kind on its machine row', () => {
  test('a test machine row carries its kind and a real machine row carries none', async () => {
    const runtime = await runtimeOf({ 'd-preview': { testInstance: 'preview' }, 'd-real': {} });
    const rows = new DaemonReachCache(runtime).reach('kernel', 'ordinary').rows();
    const kindOf = (id: string) => rows.find(row => row.daemon === id)?.testInstance;
    expect(kindOf('d-preview')).toBe('preview');
    expect(kindOf('d-real')).toBeUndefined();
    expect(rows.map(row => row.daemon).sort()).toEqual(['d-preview', 'd-real']);
  });
});

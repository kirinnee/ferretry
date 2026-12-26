/** "Seen by" names follow new runtimes: a runtime that appears after the first read is named once the machine says so. */
import { describe, expect, it } from 'bun:test';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { RuntimeCatalogSchema, RuntimesChanged, type RuntimeView } from '@ferretry/plugin-runtimes/contract';
import { useRuntimeNames } from '../../../app/lib/runtime-names.ts';

const runtime = (wrapper: string): RuntimeView => ({
  id: `rt-${wrapper}`,
  name: wrapper,
  wrapper,
  harness: 'claude-code',
  credential: { id: `login-${wrapper}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: {
    harness: 'claude-code',
    available: { available: true },
    applied: [],
    skipped: [],
    conflicts: [],
    partial: [],
  },
  modelSet: { source: 'harness-default' },
  launch: { available: true },
  sameAs: [],
});
const catalog = (...runtimes: RuntimeView[]) => RuntimeCatalogSchema.parse({ format: 'present', runtimes });

describe('useRuntimeNames follows the machine', () => {
  it('names a runtime that appears later, on a runtimes event or a login event, but not on a login status', async () => {
    let now = catalog(runtime('box'));
    const heard = new Map<string, (payload: unknown) => void>();
    const calls: { route: string; init: unknown }[] = [];
    const client = {
      call: (async (route: string, init?: unknown) => {
        calls.push({ route, init });
        if (route === 'GET /v1/runtimes') return now;
        throw new Error('no logins');
      }) as never,
      subscribe: ((event: { name: string }, listener: (payload: unknown) => void) => {
        heard.set(event.name, listener);
        return () => undefined;
      }) as never,
    };
    function Probe() {
      return <p data-probe="">{[...useRuntimeNames(client).keys()].join(',') || 'none'}</p>;
    }
    const view = await mount(<Probe />);
    await settleUntil(() => document.querySelector('[data-probe]')?.textContent === 'box', 'the first read', interact);
    const reads = () => calls.filter(call => call.route === 'GET /v1/runtimes').length;
    expect(reads()).toBe(1);
    now = catalog(runtime('box'), runtime('desk'));
    // A login's status comes often and changes no word here.
    await interact(async () => heard.get(LoginChanged.name)?.({ loginId: 'login-desk', change: 'status' }));
    expect(reads()).toBe(1);
    await interact(async () => heard.get(RuntimesChanged.name)?.({ runtimes: ['desk'], profiles: [], modelSets: [] }));
    await settleUntil(
      () => document.querySelector('[data-probe]')?.textContent === 'box,desk',
      'the new runtime',
      interact,
    );
    expect(reads()).toBe(2);
    // The background read is quiet.
    expect(calls.filter(call => call.route === 'GET /v1/runtimes')[1]?.init).toMatchObject({ quiet: true });
    await view.unmount();
  });
});

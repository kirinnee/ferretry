import { expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { downloadOpening } from '../../../../app/lib/download-opening.ts';
import { DownloadLinkTab } from '../../../../app/lib/download-link-tab.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { linkWorld } from '../../../support/worker/links.ts';

async function context() {
  const w = await linkWorld();
  const tab = new DownloadLinkTab(undefined);
  const seed = {
    key: 'A'.repeat(43),
    bundleId: w.secrets.bundleId,
    publisher: w.link.publisher,
    storeOrigin: 'https://links.example.test',
  };
  tab.seed(seed);
  const owner = downloadOpening(tab);
  let delivery: Error | undefined;
  let ready: Error | undefined;
  const client = fakeClient({
    'GET /v1/registry/links/ready': () => {
      if (ready) throw ready;
      return { ready: true, scopes: ['project'] };
    },
    'POST /v1/registry/links/open': () => {
      throw delivery ?? new Error('machine offline');
    },
  });
  const chosen = {
    machine: { connection: daemonConnection({ daemonId: 'alpha' }), name: 'Laptop' },
    host: { createClient: client.factory },
  };
  const network = {
    peek: async () => ({ version: 1 as const, kind: 'one-time' as const }),
    open: async (_seed: unknown, _host: string, spent: () => void) => {
      spent();
      return w.bundle;
    },
  };
  return {
    tab,
    seed,
    owner,
    chosen,
    network,
    client,
    delivery: (error: Error) => {
      delivery = error;
    },
    ready: (error: Error) => {
      ready = error;
    },
  };
}

test('an old or missing machine client refuses readiness explicitly and cannot spend a download', async () => {
  const r = await context();
  const absent = { ...r.chosen, host: {} };
  await expect(r.owner.ready(absent)).rejects.toThrow('No chosen machine client');
  await r.owner.open(absent, r.seed, r.seed.storeOrigin, r.network);
  expect(r.tab.read()?.state).toBe('seed');
  r.ready(new DaemonCallError(404, 'not_found', 'older machine'));
  await expect(r.owner.ready(r.chosen)).rejects.toThrow('Update Ferretry');
  await r.owner.open(r.chosen, r.seed, r.seed.storeOrigin, r.network);
  expect(r.owner.snapshot().failure).toContain('Update Ferretry');
  expect(r.tab.read()?.state).toBe('seed');
});

test('an expired or replaced tab seed is refused after readiness without sending the previous arrival', async () => {
  const r = await context();
  r.tab.clear();
  let fetches = 0;
  await r.owner.open(r.chosen, r.seed, r.seed.storeOrigin, {
    ...r.network,
    open: async () => {
      fetches++;
      throw Error('must not fetch');
    },
  });
  expect(fetches).toBe(0);
  expect(r.owner.snapshot().failure).toContain('has not been used');
  r.tab.seed({ ...r.seed, bundleId: 'B'.repeat(22) });
  expect(downloadOpening(r.tab)).not.toBe(r.owner);
  await r.owner.open(r.chosen, r.seed, r.seed.storeOrigin, r.network);
  expect(r.tab.read()).toMatchObject({ state: 'seed', seed: { bundleId: 'B'.repeat(22) } });
});

test('a permanent daemon refusal drops the foreign copy while a repeated outage keeps delivery retryable', async () => {
  for (const [code, sentence] of [
    ['registry_signature_invalid', 'These bytes do not verify.'],
    ['registry_preview_expired', 'The review ended. Ask for a new link.'],
  ] as const) {
    const r = await context();
    await r.owner.resend();
    await r.owner.open(r.chosen, r.seed, r.seed.storeOrigin, r.network);
    expect(r.owner.snapshot().retry).toBe(true);
    await r.owner.resend();
    expect(r.owner.snapshot().retry).toBe(true);
    r.delivery(new DaemonCallError(410, code, sentence));
    await r.owner.resend();
    expect(r.owner.snapshot().retry).toBe(false);
    expect(r.owner.snapshot().failure).toContain(
      code === 'registry_preview_expired' ? 'The review ended' : 'Nothing was installed',
    );
    r.owner.clear();
    expect(r.owner.snapshot().chosen).toBeNull();
  }
});

test('leaving and a second Open cannot discard or duplicate an operation that is already running', async () => {
  const r = await context();
  let release = () => {};
  const waiting = new Promise<void>(resolve => {
    release = resolve;
  });
  let fetches = 0;
  const network = {
    ...r.network,
    open: async () => {
      fetches++;
      await waiting;
      throw Error('lost reply');
    },
  };
  const first = r.owner.open(r.chosen, r.seed, r.seed.storeOrigin, network);
  await new Promise(resolve => setTimeout(resolve, 0));
  r.owner.clear();
  expect(r.owner.snapshot().busy).toBe(true);
  await r.owner.open(r.chosen, r.seed, r.seed.storeOrigin, network);
  expect(fetches).toBe(1);
  release();
  await first;
  expect(r.owner.snapshot().busy).toBe(false);
  r.owner.clear();
});

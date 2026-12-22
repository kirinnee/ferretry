import { afterEach, describe, expect, it } from 'bun:test';
import { installManualClock, type ManualClock } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import {
  registryClientOf,
  machineRegistryClient,
  machinePluginClient,
  NO_MACHINE_SENTENCE,
  routeFor,
} from '../../../app/lib/registry-client.ts';
import manifest from '../../../manifest.ts';

let clock: ManualClock | undefined;
afterEach(() => {
  clock?.restore();
  clock = undefined;
});
/** Moves the page's clock a few milliseconds at a time, with a turn of the event loop between, until `pending` settles. */
const runClockUntil = async (pending: Promise<unknown>): Promise<void> => {
  let over = false;
  const done = pending.then(
    () => {
      over = true;
    },
    () => {
      over = true;
    },
  );
  for (let step = 0; step < 1_000 && !over; step += 1) {
    clock?.advance(10);
    await new Promise(resolve => setImmediate(resolve));
  }
  await done;
};

const calls: { route: string; init: unknown }[] = [];
const recording = (answer: unknown): Pick<PluginClient, 'call'> => ({
  call: (async (route: string, init?: unknown) => {
    calls.push({ route, init });
    return answer;
  }) as PluginClient['call'],
});

describe('the Registries client by route key', () => {
  it('addresses every route the manifest declares by its own key', () => {
    for (const declared of manifest.actions.routes) {
      const space = declared.key.indexOf(' ');
      const path = declared.key.slice(space + 1).replace(/:([A-Za-z]+)/gu, (_all, name: string) => `${name}-1`);
      expect(routeFor(declared.key.slice(0, space), path)?.key).toBe(declared.key);
    }
  });

  it('prefers a literal segment over a placeholder (`/store` is not a link id)', () => {
    expect(routeFor('GET', '/v1/registry-links/store')?.key).toBe('GET /v1/registry-links/store');
    expect(routeFor('GET', '/v1/registry-links/lnk_x')?.key).toBe('GET /v1/registry-links/:linkId');
  });

  it('hands a placeholder the segment as written when it is not valid percent-encoding, and decodes one that is', () => {
    expect(routeFor('GET', '/v1/registry-links/lnk%20x')?.params).toEqual({ linkId: 'lnk x' });
    expect(routeFor('GET', '/v1/registry-links/lnk%E0%A4%A')?.params).toEqual({ linkId: 'lnk%E0%A4%A' });
  });

  it('sends params, query and a JSON body through the route key', async () => {
    calls.length = 0;
    const client = registryClientOf(recording({ ok: true }));
    await client.request('/v1/registries/cat_1?sourceState=1', z.object({ ok: z.boolean() }), {
      method: 'PATCH',
      body: JSON.stringify({ name: 'x' }),
    });
    expect(calls).toEqual([
      {
        route: 'PATCH /v1/registries/:id',
        init: { params: { id: 'cat_1' }, query: { sourceState: '1' }, body: { name: 'x' } },
      },
    ]);
  });

  it('carries a person’s press (`quiet: false`) to the route call, and nothing for the page’s own read', async () => {
    calls.length = 0;
    const client = registryClientOf(recording({ ok: true }));
    await client.request('/v1/registries', z.object({ ok: z.boolean() }));
    await client.request('/v1/registries', z.object({ ok: z.boolean() }), { quiet: false });
    expect(calls).toEqual([
      { route: 'GET /v1/registries', init: {} },
      { route: 'GET /v1/registries', init: { quiet: false } },
    ]);
  });

  it('refuses a path no declared route matches, before anything is sent', async () => {
    calls.length = 0;
    const client = registryClientOf(recording({}));
    await expect(client.request('/v1/terminals', z.unknown())).rejects.toThrow('declares no route');
    await expect(client.request('/v1/registries/cat_1/unknown', z.unknown())).rejects.toThrow('declares no route');
    expect(calls).toEqual([]);
  });

  it('reads Access’s paired-devices list by GET only, for this device’s id', async () => {
    calls.length = 0;
    const client = registryClientOf(recording({ devices: [], hostLocal: true }));
    await client.request('/v1/pair/devices', z.unknown());
    expect(calls.map(call => call.route)).toEqual(['GET /v1/pair/devices']);
    await expect(client.request('/v1/pair/devices', z.unknown(), { method: 'DELETE' })).rejects.toThrow(
      'declares no route',
    );
  });

  it('reads the NAMES of secrets (a value is never listed) and nothing else beyond its own routes', async () => {
    calls.length = 0;
    const client = registryClientOf(recording({ health: 'ready', secrets: [{ name: 'ACME' }] }));
    await client.request('/v1/secrets', z.unknown());
    expect(calls.map(call => call.route)).toEqual(['GET /v1/secrets']);
    await expect(client.request('/v1/secrets', z.unknown(), { method: 'POST', body: '{}' })).rejects.toThrow(
      'declares no route',
    );
  });
});

describe('N2 the client refuses what it cannot carry instead of dropping it', () => {
  it('throws on a header other than content-type and on a body that is not a string, sending nothing', async () => {
    calls.length = 0;
    const client = registryClientOf(recording({}));
    await expect(
      client.request('/v1/registries/cat_1', z.unknown(), {
        method: 'PATCH',
        headers: { 'if-match': 'v1' },
        body: '{}',
      }),
    ).rejects.toThrow('cannot carry the request header if-match');
    await expect(
      client.request('/v1/registries/cat_1', z.unknown(), { method: 'PATCH', body: new Uint8Array([1]) }),
    ).rejects.toThrow('only a JSON string body');
    await client.request('/v1/registries/cat_1', z.unknown(), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(calls).toHaveLength(1);
  });
});

describe('the registry client of any paired machine', () => {
  const own = registryClientOf(recording({ own: true }));
  const elsewhere = recording({ elsewhere: true }) as PluginClient;
  const clientOf = machineRegistryClient(own, 'd1', new Map([['d2', elsewhere]]));

  it('answers the half’s own client for its machine and Registries’ row client for another', async () => {
    expect(await clientOf({ daemonId: 'd1' })).toBe(own);
    calls.length = 0;
    const other = await clientOf({ daemonId: 'd2' });
    await other.request('/v1/registries', z.unknown());
    expect(calls.map(call => call.route)).toEqual(['GET /v1/registries']);
  });

  it('refuses, saying so, for a machine with no Registries row', async () => {
    await expect(clientOf({ daemonId: 'd3' })).rejects.toThrow(NO_MACHINE_SENTENCE);
  });

  it('m2 an install on a machine still connecting waits for its row; an off Registries says its own sentence', async () => {
    const rows = new Map<string, PluginClient>();
    const waiting = machineRegistryClient(own, 'd1', {
      clients: () => rows,
      whyNone: () => ({ waiting: true, line: 'Checking what this daemon offers…' }),
    });
    clock = installManualClock();
    const pending = waiting({ daemonId: 'd2' });
    setTimeout(() => rows.set('d2', elsewhere), 150);
    await runClockUntil(pending);
    await pending;
    const off = machineRegistryClient(own, 'd1', {
      clients: () => new Map(),
      whyNone: () => ({ waiting: false, line: 'Registries is off on this daemon.' }),
    });
    await expect(off({ daemonId: 'd3' })).rejects.toThrow('Registries is off on this daemon.');
  });

  it('R2-n1 a row the shell allows before the row map has caught up is one more loop, not an end', async () => {
    const rows = new Map<string, PluginClient>();
    const client = machineRegistryClient(own, 'd1', { clients: () => rows, whyNone: () => undefined });
    clock = installManualClock();
    const pending = client({ daemonId: 'd2' });
    setTimeout(() => rows.set('d2', elsewhere), 150);
    await runClockUntil(pending);
    await pending;
  });
});

describe('the plugin client of any paired machine', () => {
  const own = recording({ own: true });
  const elsewhere = recording({ elsewhere: true }) as PluginClient;
  const clientOf = machinePluginClient(own, 'd1', new Map([['d2', elsewhere]]));

  it('answers the half’s own client for its machine and the row client for another, never the own for another', async () => {
    expect(await clientOf({ daemonId: 'd1' })).toBe(own);
    expect(await clientOf({ daemonId: 'd2' })).toBe(elsewhere);
    expect(await clientOf({ daemonId: 'd2' })).not.toBe(own);
  });

  it('refuses, saying so, for a machine with no row', async () => {
    await expect(clientOf({ daemonId: 'd3' })).rejects.toThrow(NO_MACHINE_SENTENCE);
  });
});

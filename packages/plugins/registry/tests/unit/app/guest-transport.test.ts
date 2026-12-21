import { expect, it } from 'bun:test';
import { z } from 'zod';
import { type MemberCarriers, type MemberSocket, type RelayClientSession, WebCryptoRelayCrypto } from '@ferretry/app';
import { guestClientOver } from '../../../app/lib/member-transport.ts';

it('opens a keyless guest session pinned to one registry and retries a failed direct carrier', async () => {
  const seen: unknown[] = [];
  const dials: string[] = [];
  const seed = {
    daemonId: `fy_daemon_${'a'.repeat(43)}`,
    daemonUrl: 'https://publisher.example.test',
    registryId: 'public-one',
  };
  const carriers: MemberCarriers = {
    rendezvous: async () => 'wss://relay.example.test',
    dial: kind => {
      dials.push(kind);
      if (kind === 'direct') throw new Error('offline');
      return { close: () => {} } as unknown as MemberSocket;
    },
    drive: async options => await options.settled,
  };
  const client = guestClientOver(carriers, new WebCryptoRelayCrypto(), seed, dependencies => {
    seen.push(dependencies.mode);
    return {
      ready: async () => {},
      live: () => true,
      request: async () => ({ kind: 'response', status: 200, headers: {}, body: '{"ok":true}' }),
      close: () => {},
    } as unknown as RelayClientSession;
  });
  expect(await client.request('/v1/shared/public/public-one/manifest', z.object({ ok: z.boolean() }))).toEqual({
    ok: true,
  });
  expect(dials).toEqual(['direct', 'relay']);
  expect(seen).toEqual([{ kind: 'guest', guest: { registryId: seed.registryId, appSession: expect.any(String) } }]);
  client.close();
});

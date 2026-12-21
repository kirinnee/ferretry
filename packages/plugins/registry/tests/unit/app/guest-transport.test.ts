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

it('a guest refusal is final and a closed client cannot open another session', async () => {
  const { RelaySessionError } = await import('@ferretry/app');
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
      return { close: () => {} } as unknown as MemberSocket;
    },
    drive: async options => await options.settled,
  };
  const client = guestClientOver(
    carriers,
    new WebCryptoRelayCrypto(),
    seed,
    () =>
      ({
        ready: async () => {
          throw new RelaySessionError('refused', 4403);
        },
        close: () => {},
      }) as unknown as RelayClientSession,
  );
  await expect(client.request('/v1/shared/public/public-one/manifest', z.unknown())).rejects.toThrow();
  expect(dials).toEqual(['direct']);
  client.close();
  await expect(client.request('/v1/shared/public/public-one/manifest', z.unknown())).rejects.toThrow();
  expect(dials).toEqual(['direct']);
});

it('reopens a guest lease once for a GET without creating or signing a browser key', async () => {
  const { RelaySessionError } = await import('@ferretry/app');
  let builds = 0;
  const seed = {
    daemonId: `fy_daemon_${'a'.repeat(43)}`,
    daemonUrl: 'https://publisher.example.test',
    registryId: 'public-one',
  };
  const carriers: MemberCarriers = {
    rendezvous: async () => undefined,
    dial: () => ({ close: () => {} }) as unknown as MemberSocket,
    drive: async options => await options.settled,
  };
  const client = guestClientOver(carriers, new WebCryptoRelayCrypto(), seed, () => {
    const number = ++builds;
    let live = true;
    return {
      ready: async () => {},
      live: () => live,
      request: async () => {
        if (number === 1) {
          live = false;
          throw new RelaySessionError('lease ended', 4441);
        }
        return { kind: 'response', status: 200, headers: {}, body: '{"ok":true}' };
      },
      close: () => {
        live = false;
      },
    } as unknown as RelayClientSession;
  });
  expect(await client.request('/v1/shared/public/public-one/manifest', z.object({ ok: z.boolean() }))).toEqual({
    ok: true,
  });
  expect(builds).toBe(2);
  client.close();
});

it('uses the offered guest carriers and fails closed when the shell offers none', async () => {
  const app = await import('@ferretry/app');
  const { spyOn } = await import('bun:test');
  const { currentGuestClient } = await import('../../../app/lib/member-transport.ts');
  const seed = {
    daemonId: `fy_daemon_${'a'.repeat(43)}`,
    daemonUrl: 'https://publisher.example.test',
    registryId: 'public-one',
  };
  await expect(currentGuestClient(seed)).rejects.toThrow();
  const carriers: MemberCarriers = {
    rendezvous: async () => undefined,
    dial: () => {
      throw new Error('not dialled until a read');
    },
    drive: async options => await options.settled,
  };
  const offered = spyOn(app, 'memberCarriers').mockReturnValue(carriers);
  try {
    const client = await currentGuestClient(seed);
    client.close();
  } finally {
    offered.mockRestore();
  }
});

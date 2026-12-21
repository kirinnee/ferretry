import { describe, expect, it } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import { networkStatus } from '../../daemon/lib/network-status.ts';
import type { ConnectivityPorts } from '../../daemon/lib/connectivity.ts';
import { WardenStatusViewSchema } from '../../daemon/lib/protocol.ts';
import { toWireStatus } from '../../daemon/lib/wire-map.ts';
import { harness } from './sweep-harness.ts';

const SINCE_ISO = InstantSchema.parse('2026-12-21T18:42:00.000Z');
const SINCE = Date.parse(SINCE_ISO);
const after: ConnectivityPorts['after'] = (ms, action) => {
  const timer = setTimeout(action, ms);
  return () => clearTimeout(timer);
};

describe('the network status reads history without probing', () => {
  it('omits the field when no ledger is available or its read fails', async () => {
    expect(await networkStatus(undefined, after)).toEqual({});
    expect(
      await networkStatus(
        {
          read: async () => {
            throw new Error('unreadable');
          },
        },
        after,
      ),
    ).toEqual({});
  });

  it('reports online for an empty ledger or only completed outages', async () => {
    expect(await networkStatus({ read: async () => [] }, after)).toEqual({ network: { offline: false } });
    expect(await networkStatus({ read: async () => [{ since: SINCE, until: SINCE + 600_000 }] }, after)).toEqual({
      network: { offline: false },
    });
  });

  it('reports the newest open outage as an instant', async () => {
    expect(await networkStatus({ read: async () => [{ since: SINCE - 1_000 }, { since: SINCE }] }, after)).toEqual({
      network: { offline: true, since: SINCE_ISO },
    });
  });

  it('bounds a held history read and shares it across concurrent and later status polls', async () => {
    let reads = 0;
    let probes = 0;
    const held = Promise.withResolvers<readonly { since: number }[]>();
    const subject = harness({
      offline: async () => {
        probes += 1;
        return true;
      },
    });
    Object.assign(subject.ports, {
      outages: {
        read: async () => {
          reads += 1;
          return await held.promise;
        },
      },
    });
    const deadline = Promise.withResolvers<'status did not respond'>();
    const timer = setTimeout(() => deadline.resolve('status did not respond'), 1_000);
    try {
      const first = subject.service.status();
      const second = subject.service.status();
      const statuses = await Promise.race([Promise.all([first, second]), deadline.promise]);
      expect(statuses).not.toBe('status did not respond');
      if (typeof statuses === 'string') return;
      for (const status of statuses) {
        expect(status).not.toHaveProperty('network');
        expect(toWireStatus(WardenStatusViewSchema.parse(status))).not.toHaveProperty('network');
      }
      expect(await subject.service.status()).not.toHaveProperty('network');
      expect(await networkStatus({ read: async () => [] }, after)).toEqual({ network: { offline: false } });
      expect(reads).toBe(1);
      expect(probes).toBe(0);
    } finally {
      clearTimeout(timer);
      held.resolve([{ since: SINCE }]);
    }
    // Finishing the old read permits a new read rather than caching an unknown answer forever.
    expect((await subject.service.status()).network).toEqual({ offline: true, since: SINCE_ISO });
    expect(reads).toBe(2);
    expect(probes).toBe(0);
  });

  it('handles a read that rejects after its deadline and permits a later retry', async () => {
    const held = Promise.withResolvers<readonly { since: number }[]>();
    let reads = 0;
    const store = {
      read: async () => {
        reads += 1;
        return reads === 1 ? await held.promise : [];
      },
    };
    try {
      expect(await networkStatus(store, after)).toEqual({});
      expect(await networkStatus(store, after)).toEqual({});
      expect(reads).toBe(1);
    } finally {
      held.reject(new Error('late read failure'));
    }
    // Let the underlying read settle before asking for fresh history.
    await held.promise.catch(() => undefined);
    await Promise.resolve();
    expect(await networkStatus(store, after)).toEqual({ network: { offline: false } });
    expect(reads).toBe(2);
  });

  it('carries the ledger through the status view without calling the act probe or writing history', async () => {
    let probes = 0;
    let reads = 0;
    const outages = [{ since: SINCE }];
    const subject = harness({
      offline: async () => {
        probes += 1;
        return false;
      },
    });
    Object.assign(subject.ports, {
      outages: {
        read: async () => {
          reads += 1;
          return outages;
        },
      },
    });

    const status = WardenStatusViewSchema.parse(await subject.service.status());
    expect(toWireStatus(status).network).toEqual({ offline: true, since: SINCE_ISO });
    outages[0] = { since: SINCE + 1_000 };
    expect((await subject.service.status()).network).toEqual({
      offline: true,
      since: InstantSchema.parse('2026-12-21T18:42:01.000Z'),
    });
    expect(probes).toBe(0);
    expect(reads).toBe(2);
    expect(outages).toEqual([{ since: SINCE + 1_000 }]);
  });

  it('updates the wire to online when history closes and omits it for an unreadable ledger', async () => {
    const subject = harness();
    let readable = true;
    Object.assign(subject.ports, {
      outages: {
        read: async () => {
          if (!readable) throw new Error('unreadable');
          return [{ since: SINCE, until: SINCE + 600_000 }];
        },
      },
    });
    expect(toWireStatus(await subject.service.status()).network).toEqual({ offline: false });
    readable = false;
    expect(toWireStatus(await subject.service.status()).network).toBeUndefined();
    expect(toWireStatus(await harness().service.status()).network).toBeUndefined();
  });
});

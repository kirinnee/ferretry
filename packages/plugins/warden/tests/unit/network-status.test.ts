import { describe, expect, it } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import { networkStatus } from '../../daemon/lib/network-status.ts';
import { WardenStatusViewSchema } from '../../daemon/lib/protocol.ts';
import { toWireStatus } from '../../daemon/lib/wire-map.ts';
import { harness } from './sweep-harness.ts';

const SINCE_ISO = InstantSchema.parse('2026-12-21T18:42:00.000Z');
const SINCE = Date.parse(SINCE_ISO);

describe('the network status reads history without probing', () => {
  it('omits the field when no ledger is available or its read fails', async () => {
    expect(await networkStatus(undefined)).toEqual({});
    expect(
      await networkStatus({
        read: async () => {
          throw new Error('unreadable');
        },
      }),
    ).toEqual({});
  });

  it('reports online for an empty ledger or only completed outages', async () => {
    expect(await networkStatus({ read: async () => [] })).toEqual({ network: { offline: false } });
    expect(await networkStatus({ read: async () => [{ since: SINCE, until: SINCE + 600_000 }] })).toEqual({
      network: { offline: false },
    });
  });

  it('reports the newest open outage as an instant', async () => {
    expect(await networkStatus({ read: async () => [{ since: SINCE - 1_000 }, { since: SINCE }] })).toEqual({
      network: { offline: true, since: SINCE_ISO },
    });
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

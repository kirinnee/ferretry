/**
 * The one published carrier set: direct, then the tunnel while it is registered, then the relays — and
 * every set parsed when it is made, so a bad one fails where somebody is watching.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import type { RelayCarrierSource } from '../../../daemon/lib/relay/discovery.ts';
import { CarriersViewSchema } from '../../../contract/index.ts';
import { carrierRoutes } from '../../../daemon/lib/runtime/mounts/carriers.ts';
import { PublishedCarrierSet } from '../../../daemon/lib/runtime/published-carriers.ts';

const RELAY: RelayCarrierSource = {
  kind: 'discovered',
  config: { url: 'wss://rendezvous.example/fy', enabled: true, reconnectSeconds: 5 },
};

describe('the published carrier set', () => {
  it('R667 should put the tunnel after direct and before the relays, and replace the whole set on a change', () => {
    // Arrange
    const published = new PublishedCarrierSet('https://workstation.example', [RELAY]);
    const before = published.current();

    // Act
    published.tunnel('https://quiet-otter.tunnels.example');
    const during = published.current();

    // Assert
    should(during.map(carrier => carrier.kind)).deepEqual(['direct', 'tunnel', 'relay']);
    should(before.map(carrier => carrier.kind)).deepEqual(['direct', 'relay']);
    should(Object.isFrozen(during)).be.true();
    should(during).not.equal(before);
  });

  it('R182 should re-derive the set on every read: a tunnel change is live at once and withdrawing it restores the earlier set', () => {
    // Arrange
    const published = new PublishedCarrierSet('https://workstation.example', [RELAY]);
    const base = published
      .current()
      .map(carrier => `${carrier.kind} ${carrier.kind === 'relay-off' ? '' : carrier.url}`);

    // Act / Assert — the change shows on the very next read, and the withdrawal leaves nothing behind.
    published.tunnel('https://quiet-otter.tunnels.example');
    should(published.current().map(carrier => carrier.kind)).deepEqual(['direct', 'tunnel', 'relay']);
    published.tunnel(undefined);
    should(
      published.current().map(carrier => `${carrier.kind} ${carrier.kind === 'relay-off' ? '' : carrier.url}`),
    ).deepEqual(base);
  });

  it('should refuse a tunnel address no device could dial, where the change is made', () => {
    // Arrange
    const published = new PublishedCarrierSet(undefined, []);

    // Act / Assert — a plain-HTTP tunnel is not one Cloudflare serves.
    should(() => published.tunnel('http://quiet-otter.tunnels.example')).throw(/tunnel address must use https/u);
    should(published.current()).deepEqual([]);
  });
});

describe("GET /v1/carriers and the daemon's own relay legs", () => {
  type Legs = () => readonly { url: string; nowMs: number; medianMs: number }[];
  const answer = async (legs: Legs | undefined) => {
    const published = new PublishedCarrierSet(undefined, [RELAY]);
    const route = carrierRoutes(published, legs)[0]!;
    const response = (await route.handle(undefined as never)) as { readonly body: string };
    return JSON.parse(response.body) as Record<string, unknown>;
  };

  it('should carry each leg, numbers and the relay it is for, beside the carriers', async () => {
    const body = await answer(() => [{ url: 'wss://relay-a.example', nowMs: 41, medianMs: 38 }]);
    should(body.relayLegs).deepEqual([{ url: 'wss://relay-a.example', nowMs: 41, medianMs: 38 }]);
    should(CarriersViewSchema.safeParse(body).success).be.true();
  });

  it('should leave the field out when there is no leg, so an older reader and a quiet relay look alike', async () => {
    should(Object.keys(await answer(() => []))).deepEqual(['carriers']);
    should(Object.keys(await answer(undefined))).deepEqual(['carriers']);
  });
});

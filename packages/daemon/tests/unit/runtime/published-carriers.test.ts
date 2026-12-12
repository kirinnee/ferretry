/**
 * The one published carrier set: direct, then the tunnel while it is registered, then the relays — and
 * every set parsed when it is made, so a bad one fails where somebody is watching.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import type { RelayCarrierSource } from '../../../src/lib/relay/discovery.ts';
import { PublishedCarrierSet } from '../../../src/lib/runtime/published-carriers.ts';

const RELAY: RelayCarrierSource = {
  kind: 'discovered',
  config: { url: 'wss://rendezvous.example/fy', enabled: true, reconnectSeconds: 5 },
};

describe('the published carrier set', () => {
  it('should put the tunnel after direct and before the relays, and replace the whole set on a change', () => {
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

  it('should publish a relay recovered after boot, keeping a registered tunnel', () => {
    // Arrange — booted direct-only, with the tunnel already up.
    const published = new PublishedCarrierSet('https://workstation.example', [
      { kind: 'direct-only', reason: 'no relay could be discovered' },
    ]);
    published.tunnel('https://quiet-otter.tunnels.example');

    // Act
    published.relaysChanged([RELAY]);

    // Assert
    should(published.current().map(carrier => carrier.kind)).deepEqual(['direct', 'tunnel', 'relay']);
    published.tunnel(undefined);
    should(published.current().map(carrier => carrier.kind)).deepEqual(['direct', 'relay']);
  });

  it('should refuse a tunnel address no device could dial, where the change is made', () => {
    // Arrange
    const published = new PublishedCarrierSet(undefined, []);

    // Act / Assert — a plain-HTTP tunnel is not one Cloudflare serves.
    should(() => published.tunnel('http://quiet-otter.tunnels.example')).throw(/tunnel address must use https/u);
    should(published.current()).deepEqual([]);
  });
});

describe('the relay refusal the published carrier set remembers', () => {
  it('should hold a refusal until the relay that gave it accepts the daemon, and never touch the published set', () => {
    // Arrange
    const published = new PublishedCarrierSet('https://workstation.example', [RELAY]);
    const before = published.current();

    // Act / Assert
    should(published.relayRefusal()).be.undefined();
    published.relayRefused('wss://rendezvous.example/fy', 'This Ferretry is too old for the hosted relay: update it');
    should(published.relayRefusal()).equal('This Ferretry is too old for the hosted relay: update it');
    should(published.current()).equal(before);
    published.relayRefused('wss://rendezvous.example/fy', undefined);
    should(published.relayRefusal()).be.undefined();
  });
});

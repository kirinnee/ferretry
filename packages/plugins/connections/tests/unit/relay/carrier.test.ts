/**
 * Whether this daemon dials at all, and with which key.
 *
 * Both decisions fail closed, and both explain themselves: a daemon with no relay and a daemon whose
 * relay is broken look identical from the outside, so the reason is part of the answer.
 */

import { describe, it } from 'bun:test';
import type { PairedDaemon } from '@ferretry/app';
import should from 'should';
import { carrierSocketUrl, daemonCarriers } from '../../../app/carriers/router.ts';
import type { ConnectionMethod } from '../../../app/lib/connection.ts';
import {
  decideRelayCarrier,
  RELAY_BANDWIDTH_RECHECK_MS,
  RELAY_BANDWIDTH_REDIAL_MIN_MS,
  RELAY_BANDWIDTH_REDIAL_SPREAD_MS,
  RELAY_CAPACITY_REDIAL_BASE_MS,
  RELAY_CAPACITY_REDIAL_CEILING_MS,
  relayBandwidthRedialDelayMs,
  relayCapacityRedialDelayMs,
  relayDialUrl,
  relayRedialDelayMs,
  relaySocketIsStale,
} from '../../../daemon/lib/relay/carrier.ts';
import { dialledRelayUrl, publishedDaemonCarriers } from '../../../daemon/lib/relay/discovery.ts';
import { DaemonRelayConfigSchema } from '../../../daemon/lib/runtime/relay-config.ts';
import { guarantee } from '../../support/guarantee.ts';

const DAEMON_ID = 'fy_daemon_HKk0mHiVBz4CHkYSCYnLK1LZ8xrxsWnkuiwlOihQaN8';

const relayConfig = (patch: Record<string, unknown> = {}) =>
  DaemonRelayConfigSchema.parse({ url: 'https://relay.example', ...patch });

describe('the relay carrier decision', () => {
  it('should refuse to dial without an address, and never invent one', () => {
    // Assert — the fail-closed cases, each with the sentence a surface shows.
    should(decideRelayCarrier(undefined, DAEMON_ID)).match({ kind: 'none', reason: /only directly/u });
    should(decideRelayCarrier(relayConfig({ enabled: false }), DAEMON_ID)).match({
      kind: 'none',
      reason: /switched off/u,
    });
    // A fingerprint that is not one cannot address a rendezvous, so dialling would put a socket on a
    // path the rendezvous refuses.
    should(decideRelayCarrier(relayConfig(), 'not-a-fingerprint')).containDeep({ kind: 'none' });
  });

  it('should derive the daemon-role socket URL and the host the claim signature covers', () => {
    // Act
    const decision = decideRelayCarrier(
      relayConfig({ url: 'https://relay.example:8443', reconnectSeconds: 45 }),
      DAEMON_ID,
    );

    // Assert
    should(decision).containDeep({
      kind: 'dial',
      socketUrl: `wss://relay.example:8443/v1/rendezvous/${DAEMON_ID}/daemon`,
      // The host as the configured URL spells it, port included: it is inside the signature.
      relayHost: 'relay.example:8443',
      // The origin only: the path carries the daemon's fingerprint and a log line must not.
      relayOrigin: 'https://relay.example:8443',
      reconnectMs: 45_000,
    });
  });

  guarantee(['R123'], 'should publish the address the daemon dials and sign the host that address names', () => {
    // Act — for every spelling a relay address takes (default port, explicit port, a path prefix, mixed case),
    // the browser is handed the published URL; the claim signature covers the host of the SAME URL.
    for (const url of [
      'https://relay.example',
      'https://relay.example:8443',
      'https://relay.example/hosted',
      'https://RELAY.Example:8443/hosted/',
    ]) {
      const config = relayConfig({ url });
      const published = publishedDaemonCarriers(undefined, [{ kind: 'configured', config }]);
      const decision = decideRelayCarrier(config, DAEMON_ID);
      should(decision.kind).equal('dial');
      if (decision.kind !== 'dial') continue;

      // Assert — one relay entry, it is the dialled address, and its host is exactly the signed host.
      const relays = published.filter(carrier => carrier.kind === 'relay');
      should(relays).have.length(1);
      should(relays[0]?.url).equal(dialledRelayUrl({ kind: 'configured', config }));
      should(new URL(relays[0]?.url ?? '').host).equal(decision.relayHost);
      // The daemon's socket is on the same host the browser will dial.
      should(new URL(decision.socketUrl).host).equal(decision.relayHost);

      // THE BROWSER HALF: the published entry goes through the browser's own path (`daemonCarriers` →
      // `carrierSocketUrl`), and the socket it dials is on the host the claim covers — port, case and prefix included.
      const paired = { daemon: DAEMON_ID, address: 'https://laptop.example.test', carriers: published } as PairedDaemon;
      const browserRelays = daemonCarriers(paired).filter(method => method.kind === 'relay');
      should(browserRelays).have.length(1);
      const browserSocket = carrierSocketUrl(browserRelays[0] as ConnectionMethod, DAEMON_ID);
      should(browserSocket).be.a.String();
      should(new URL(browserSocket ?? '').host).equal(decision.relayHost);
    }

    // A switched-off relay publishes no address, so there is no host for a browser to dial unsigned.
    const off = relayConfig({ enabled: false });
    should(publishedDaemonCarriers(undefined, [{ kind: 'configured', config: off }])).deepEqual([
      { kind: 'relay-off', reason: 'owner-off' },
    ]);
    should(decideRelayCarrier(off, DAEMON_ID).kind).equal('none');
  });

  it('should ask a rendezvous for its features in the query, leaving the route untouched', () => {
    const route = 'wss://relay.example/hosted/v1/rendezvous/fy_daemon_x/daemon';
    const dialled = new URL(relayDialUrl(route));
    should(`${dialled.origin}${dialled.pathname}`).equal(route);
    should(dialled.searchParams.get('features')).equal('claim-probe,claim-handover,hibernate-v1');
  });

  it('should read silence as death rather than waiting for a close that never comes', () => {
    // Assert
    should(relaySocketIsStale(0, 44_999)).be.false();
    should(relaySocketIsStale(0, 45_000)).be.true();
  });
});

describe('the redial schedule', () => {
  it('should redial the first time immediately, whatever the jitter draw', () => {
    // Assert
    for (const random of [0, 0.5, 1]) should(relayRedialDelayMs(0, random, 5_000)).equal(0);
  });

  it('should double the window from 500 ms and keep the delay in its upper half', () => {
    // Assert — attempt n has window 500 × 2^(n−1): the bottom of the range at random 0, the top at 1.
    should([1, 2, 3, 4].map(attempt => relayRedialDelayMs(attempt, 0, 10_000))).deepEqual([250, 500, 1_000, 2_000]);
    should([1, 2, 3, 4].map(attempt => relayRedialDelayMs(attempt, 1, 10_000))).deepEqual([500, 1_000, 2_000, 4_000]);
    should(relayRedialDelayMs(3, 0.5, 10_000)).equal(1_500);
  });

  it('should never exceed the ceiling, however long the outage runs', () => {
    // Assert
    should(relayRedialDelayMs(10, 1, 5_000)).equal(5_000);
    should(relayRedialDelayMs(10, 0, 5_000)).equal(2_500);
    should(relayRedialDelayMs(1_000_000, 1, 5_000)).equal(5_000);
  });

  it('should read the configured seconds as a ceiling clamped to one through ten seconds', () => {
    // Assert — a ceiling of an hour is ten seconds; of a millisecond is one second.
    should(relayRedialDelayMs(20, 1, 3_600_000)).equal(10_000);
    should(relayRedialDelayMs(20, 1, 1)).equal(1_000);
    should(relayRedialDelayMs(20, 1, -5)).equal(1_000);
    should(relayRedialDelayMs(20, 1, Number.POSITIVE_INFINITY)).equal(10_000);
    should(relayRedialDelayMs(20, 1, Number.NEGATIVE_INFINITY)).equal(1_000);
  });

  it('should be total: unusable inputs normalise rather than become a zero-length timer', () => {
    // Assert — an unusable attempt is the first redial and an infinite one the longest window.
    should(relayRedialDelayMs(Number.NaN, 1, 5_000)).equal(0);
    should(relayRedialDelayMs(-3, 1, 5_000)).equal(0);
    should(relayRedialDelayMs(Number.NEGATIVE_INFINITY, 1, 5_000)).equal(0);
    should(relayRedialDelayMs(Number.POSITIVE_INFINITY, 1, 5_000)).equal(5_000);
    should(relayRedialDelayMs(2.9, 0, 5_000)).equal(relayRedialDelayMs(2, 0, 5_000));
    // An unusable draw is the bottom of the range, never a shorter wait than the schedule allows.
    should(relayRedialDelayMs(3, Number.NaN, 10_000)).equal(1_000);
    should(relayRedialDelayMs(3, Number.POSITIVE_INFINITY, 10_000)).equal(1_000);
    should(relayRedialDelayMs(3, -1, 10_000)).equal(1_000);
    should(relayRedialDelayMs(3, 7, 10_000)).equal(2_000);
    // An unusable ceiling is the five-second default.
    should(relayRedialDelayMs(20, 1, Number.NaN)).equal(5_000);
  });
});

describe('the redial schedule after a hosted connection ceiling', () => {
  it('should wait minutes, doubling to a ten-minute window, with equal jitter', () => {
    should([1, 2, 3, 4, 9].map(refusals => relayCapacityRedialDelayMs(refusals, 1))).deepEqual([
      RELAY_CAPACITY_REDIAL_BASE_MS,
      240_000,
      480_000,
      RELAY_CAPACITY_REDIAL_CEILING_MS,
      RELAY_CAPACITY_REDIAL_CEILING_MS,
    ]);
    should(relayCapacityRedialDelayMs(1, 0)).equal(RELAY_CAPACITY_REDIAL_BASE_MS / 2);
    should(relayCapacityRedialDelayMs(1, 0.5)).equal(90_000);
  });

  it('should be total: an unusable count is the first refusal, an unusable random the bottom of the range', () => {
    should(relayCapacityRedialDelayMs(Number.NaN, 1)).equal(RELAY_CAPACITY_REDIAL_BASE_MS);
    should(relayCapacityRedialDelayMs(-3, 1)).equal(RELAY_CAPACITY_REDIAL_BASE_MS);
    should(relayCapacityRedialDelayMs(Number.POSITIVE_INFINITY, 1)).equal(RELAY_CAPACITY_REDIAL_CEILING_MS);
    should(relayCapacityRedialDelayMs(1, Number.NaN)).equal(RELAY_CAPACITY_REDIAL_BASE_MS / 2);
    should(relayCapacityRedialDelayMs(1, 7)).equal(RELAY_CAPACITY_REDIAL_BASE_MS);
  });
});

describe('the redial schedule after a hosted byte ceiling', () => {
  it('should wait until the reset, between a minute and the recheck interval, spread after it', () => {
    should(relayBandwidthRedialDelayMs(300_000, 0)).equal(300_000);
    should(relayBandwidthRedialDelayMs(300_000, 1)).equal(300_000 + RELAY_BANDWIDTH_REDIAL_SPREAD_MS);
    should(relayBandwidthRedialDelayMs(5_000, 0)).equal(RELAY_BANDWIDTH_REDIAL_MIN_MS);
    should(relayBandwidthRedialDelayMs(-5_000, 0)).equal(RELAY_BANDWIDTH_REDIAL_MIN_MS);
    should(relayBandwidthRedialDelayMs(20 * 3_600_000, 0)).equal(RELAY_BANDWIDTH_RECHECK_MS);
  });

  it('should be total: an unusable wait is the recheck interval, an unusable random adds nothing', () => {
    should(relayBandwidthRedialDelayMs(Number.NaN, 0)).equal(RELAY_BANDWIDTH_RECHECK_MS);
    should(relayBandwidthRedialDelayMs(Number.POSITIVE_INFINITY, 0)).equal(RELAY_BANDWIDTH_RECHECK_MS);
    should(relayBandwidthRedialDelayMs(300_000, Number.NaN)).equal(300_000);
    should(relayBandwidthRedialDelayMs(300_000, 7)).equal(300_000 + RELAY_BANDWIDTH_REDIAL_SPREAD_MS);
  });
});

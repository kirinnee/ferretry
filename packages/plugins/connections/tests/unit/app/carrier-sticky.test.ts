/**
 * THE WORDS A PAGE'S SETTLED CARRIER IS SHOWN WITH (`app/lib/carrier-sticky.ts`, `docs/relay-protocol.md` §15).
 */
import { describe, expect, test } from 'bun:test';
import {
  type CarriedChoice,
  decidedChoice,
  racesAgainstTheRelay,
  switchedChoice,
} from '../../../app/lib/carrier-sticky.ts';
import type { ConnectionMethod } from '../../../app/lib/connection.ts';

const TUNNEL: ConnectionMethod = { kind: 'tunnel', tunnelUrl: 'https://abc.tunnel.example' };
const RELAY: ConnectionMethod = { kind: 'relay', relayUrl: 'wss://relay.example' };
const DIRECT: ConnectionMethod = { kind: 'direct', daemonUrl: 'https://laptop.example.test' };
const WEBRTC: ConnectionMethod = { kind: 'webrtc' };

const carried = (method: ConnectionMethod, passedOver: CarriedChoice['passedOver'] = []): CarriedChoice => ({
  ok: true,
  method,
  reason: 'the walk’s own sentence',
  passedOver,
});

describe('which carriers take part in the race', () => {
  test.each([
    [TUNNEL, true],
    [RELAY, true],
    [DIRECT, false],
    [WEBRTC, false],
  ] as const)('%j -> %p', (input, expected) => {
    // Act
    const actual = racesAgainstTheRelay(input);

    // Assert
    expect(actual).toBe(expected);
  });
});

describe('the sentence for the carrier a race decided', () => {
  test('a tunnel that answered with nothing passed over says it answered first', () => {
    // Arrange
    const input = carried(TUNNEL);

    // Act
    const actual = decidedChoice(input);

    // Assert
    expect(actual.reason).toBe('Connected over Cloudflare tunnel — it answered first when this page opened.');
    expect(actual.method).toBe(TUNNEL);
  });

  test('a carrier that won with something passed over keeps the walk’s own sentence', () => {
    // Arrange
    const slower = [{ method: TUNNEL, detail: 'no answer within 1.2 s', outraced: true as const }];
    const inputs = [carried(RELAY, slower), carried(TUNNEL, slower), carried(RELAY)];

    for (const input of inputs) {
      // Act
      const actual = decidedChoice(input);

      // Assert
      expect(actual).toBe(input);
    }
  });
});

describe('the sentence for a carrier that took over from a winner that stopped answering', () => {
  test.each([
    [RELAY, TUNNEL, 'Connected over a relay — Cloudflare tunnel stopped answering at 5:12 PM, so this page switched.'],
    [TUNNEL, RELAY, 'Connected over Cloudflare tunnel — a relay stopped answering at 5:12 PM, so this page switched.'],
  ] as const)('%j after %j', (carrier, stopped, expected) => {
    // Arrange
    const input = carried(carrier, [{ method: stopped, detail: 'refused' }]);

    // Act
    const actual = switchedChoice(input, { method: stopped, at: 1 }, () => '5:12 PM');

    // Assert
    expect(actual.reason).toBe(expected);
    expect(actual.passedOver).toBe(input.passedOver);
  });

  test('the time is written in this device’s local clock when no format is given', () => {
    // Arrange
    const input = carried(RELAY);

    // Act
    const actual = switchedChoice(input, { method: TUNNEL, at: Date.UTC(2026, 11, 18, 17, 12) });

    // Assert
    expect(actual.reason).toMatch(/^Connected over a relay — Cloudflare tunnel stopped answering at \d{1,2}:12/u);
  });
});

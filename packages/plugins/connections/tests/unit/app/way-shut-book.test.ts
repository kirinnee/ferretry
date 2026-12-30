/**
 * WHEN ONLY THE WAY A PERSON CHOSE GETS NO ANSWER (`app/features/carrier/way-shut-book.ts`): which choice is in doubt, what the
 * press does, and that the line neither blinks back to old words while the new way is tried nor offers the same press again.
 */
import { describe, expect, test } from 'bun:test';
import type { PairedDaemon } from '@ferretry/app';
import { WayShutBook, wayShutChoice } from '../../../app/features/carrier/way-shut-book.ts';
import { CarrierPreferenceStore, type CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import type { ConnectionHealthState } from '../../../app/lib/connection-health.ts';

type Cause = 'device-offline' | 'daemon-unreachable' | 'relay-unreachable' | 'unknown';
const reconnecting = (
  cause: Cause,
  extra: { readonly attempt?: number; readonly nextAttemptAt?: number | null } = {},
): ConnectionHealthState => ({
  kind: 'reconnecting',
  since: 0,
  attempt: extra.attempt ?? 1,
  nextAttemptAt: extra.nextAttemptAt ?? null,
  failures: [],
  cause,
  stalled: false,
});

const DAEMON = 'fy_daemon_a';
const paired = (over: Partial<PairedDaemon> = {}): PairedDaemon => ({
  daemon: DAEMON,
  machine: 'Nova',
  deviceId: 'd',
  address: 'https://daemon.test',
  carriers: [],
  pairedAt: 1,
  lastSelectedAt: 1,
  ...over,
});
/** Paired over its own address: a press on "Relay only" has the tunnel and that address to add. */
const directPaired = paired({ pairedOver: 'direct' });

describe('which choice is in doubt', () => {
  test('a narrowed choice is, while the machine is in an outage: it may be on, nobody can tell', () => {
    for (const chosen of ['tunnel', 'webrtc', 'direct'] as const)
      for (const cause of ['unknown', 'daemon-unreachable', 'relay-unreachable'] as const)
        expect(wayShutChoice(chosen, reconnecting(cause), paired())).toBe(chosen);
  });

  test('Auto, the default, a reached machine and one nothing is known of are never in doubt', () => {
    expect(wayShutChoice('auto', reconnecting('unknown'), paired())).toBeUndefined();
    expect(wayShutChoice(undefined, reconnecting('unknown'), paired())).toBeUndefined();
    expect(wayShutChoice('tunnel', { kind: 'connected' }, paired())).toBeUndefined();
    expect(wayShutChoice('tunnel', { kind: 'unknown' }, paired())).toBeUndefined();
  });

  test('the device being offline is not the choice’s fault', () => {
    expect(wayShutChoice('tunnel', reconnecting('device-offline'), paired())).toBeUndefined();
  });

  test('a relay that says nobody is home is the machine being off, not the way', () => {
    expect(wayShutChoice('relay', reconnecting('daemon-unreachable'), directPaired)).toBeUndefined();
  });

  test('Relay only is in doubt when the default has another way to add, and not when it has none', () => {
    expect(wayShutChoice('relay', reconnecting('relay-unreachable'), directPaired)).toBe('relay');
    // paired over a relay alone: Use the default would walk the same relay and change nothing
    expect(wayShutChoice('relay', reconnecting('relay-unreachable'), paired())).toBeUndefined();
    expect(wayShutChoice('relay', reconnecting('relay-unreachable'), undefined)).toBeUndefined();
  });
});

/** A book over fakes: a store that keeps its choices in memory and a health the test moves by hand. */
function rig(start: CarrierPreference | undefined, health: ConnectionHealthState, daemon = paired()) {
  let stored: string | null = start === undefined ? null : JSON.stringify({ [DAEMON]: start });
  const preferences = new CarrierPreferenceStore({
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  });
  let state = health;
  const listeners = new Set<() => void>();
  const retries: string[] = [];
  const book = new WayShutBook({
    preferences,
    health: {
      state: () => state,
      subscribe: (_daemon, listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      retryNow: id => void retries.push(id),
    },
    daemons: { snapshot: () => ({ daemons: [daemon], selected: DAEMON }) },
  });
  return {
    book,
    preferences,
    retries,
    move(next: ConnectionHealthState) {
      state = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

describe('the one fact the shell’s lines and the escape line share', () => {
  test('"Tunnel only" in an outage: the choice is named and the press goes back to Relay', () => {
    const { book } = rig('tunnel', reconnecting('unknown'));
    const way = book.of(DAEMON);
    expect(way?.choice).toBe('Tunnel only');
    expect(way?.act?.label).toBe('Back to Relay');
  });

  test('any other narrowed choice offers "Use the default"', () => {
    const way = rig('webrtc', reconnecting('unknown')).book.of(DAEMON);
    expect(way?.act?.label).toBe('Use the default');
  });

  test('nothing is said with no choice, with Auto, or for a machine that is fine', () => {
    expect(rig(undefined, reconnecting('unknown')).book.of(DAEMON)).toBeUndefined();
    expect(rig('auto', reconnecting('unknown')).book.of(DAEMON)).toBeUndefined();
    expect(rig('tunnel', { kind: 'connected' }).book.of(DAEMON)).toBeUndefined();
  });

  test('the same fact is the same value, so a store snapshot does not loop', () => {
    const { book, move } = rig('tunnel', reconnecting('unknown'));
    const first = book.of(DAEMON);
    move(reconnecting('unknown', { attempt: 2 }));
    expect(book.of(DAEMON)).toBe(first);
  });

  test('Relay only with no other way to try offers no press at all', () => {
    expect(rig('relay', reconnecting('relay-unreachable')).book.of(DAEMON)).toBeUndefined();
    expect(rig('relay', reconnecting('relay-unreachable'), directPaired).book.of(DAEMON)?.act?.label).toBe(
      'Use the default',
    );
  });
});

describe('after the press: trying, then what it always said', () => {
  test('the press changes the choice, asks again now, and the line says Trying, never the old offer', () => {
    const { book, preferences, retries } = rig('tunnel', reconnecting('unknown', { attempt: 1 }));
    book.of(DAEMON)?.act?.run();
    expect(preferences.preference(DAEMON)).toBe('relay');
    expect(retries).toEqual([DAEMON]);
    const trying = book.of(DAEMON);
    // Not "can't reach over Relay only, use the default": the old outage reads as the new choice's, and is not said.
    expect(trying).toMatchObject({ choice: 'Tunnel only', trying: 'Relay' });
    expect(trying?.act).toBeUndefined();
  });

  test('the line stays while the new attempt is under way, and also when only the old one ends', () => {
    const { book, move } = rig('tunnel', reconnecting('unknown', { attempt: 1 }), directPaired);
    book.of(DAEMON)?.act?.run();
    move(reconnecting('unknown', { attempt: 1, nextAttemptAt: 5 })); // the attempt the press found, ending
    expect(book.of(DAEMON)?.trying).toBe('Relay');
    move(reconnecting('unknown', { attempt: 2, nextAttemptAt: null })); // the press's own, begun
    expect(book.of(DAEMON)?.trying).toBe('Relay');
  });

  test('when the new way gets no answer either, nothing more is offered: the lines say offline as today', () => {
    const { book, move } = rig('tunnel', reconnecting('unknown', { attempt: 1 }), directPaired);
    book.of(DAEMON)?.act?.run();
    move(reconnecting('unknown', { attempt: 2, nextAttemptAt: 9 })); // the press's attempt ended, no answer
    expect(book.of(DAEMON)).toBeUndefined();
    // not offered a second time, however the outage is measured again
    move(reconnecting('relay-unreachable', { attempt: 3, nextAttemptAt: 12 }));
    expect(book.of(DAEMON)).toBeUndefined();
  });

  test('an answer ends it: the line leaves, and a later outage on a new choice may offer again', () => {
    const { book, move, preferences } = rig('tunnel', reconnecting('unknown', { attempt: 1 }), directPaired);
    book.of(DAEMON)?.act?.run();
    move({ kind: 'connected' });
    expect(book.of(DAEMON)).toBeUndefined();
    preferences.set(DAEMON, 'webrtc');
    move(reconnecting('unknown', { attempt: 1 }));
    expect(book.of(DAEMON)?.choice).toBe('WebRTC only');
  });

  test('the person choosing something else meanwhile ends the press’s hold', () => {
    const { book, move, preferences } = rig('tunnel', reconnecting('unknown', { attempt: 1 }), directPaired);
    book.of(DAEMON)?.act?.run();
    move(reconnecting('unknown', { attempt: 2, nextAttemptAt: 9 }));
    preferences.set(DAEMON, 'direct');
    expect(book.of(DAEMON)?.choice).toBe('Direct only');
  });
});

describe('the shell’s line and the plugin’s own never offer the press twice', () => {
  test('a claim stands the plugin’s line down until it is released', () => {
    const { book } = rig('tunnel', reconnecting('unknown'));
    let heard = 0;
    book.subscribeClaims(() => (heard += 1));
    expect(book.claimed(DAEMON)).toBe(false);
    const release = book.claim(DAEMON);
    const second = book.claim(DAEMON);
    expect(book.claimed(DAEMON)).toBe(true);
    release();
    expect(book.claimed(DAEMON)).toBe(true); // the second line still stands
    second();
    second(); // twice is once
    expect(book.claimed(DAEMON)).toBe(false);
    expect(heard).toBe(4);
  });
});

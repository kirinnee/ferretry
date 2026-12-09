import { describe, expect, test } from 'bun:test';
import { decodeDownlinkUnit, type StreamSnapshot } from '../../../contract/index.ts';
import { packUnit } from '../../../daemon/lib/stream/units.ts';

/** A class A unit's snapshot slot is 510 bytes: a refusal that does not fit with everything else says itself first. */
describe('a snapshot that is larger than its slot', () => {
  const crowded: StreamSnapshot = {
    v: 2,
    state: 'listening',
    nonce: '0123456789abcdef',
    turn: 12,
    last: { turn: 11, outcome: 'sent', sendId: 's'.repeat(160), code: 'c'.repeat(64) },
    scanned: 123_456,
    error: { code: 'fleet_not_granted', message: 'm'.repeat(200) },
  };

  test('on class A the person-optional fields go first, and the refusal, the state and the nonce stay', () => {
    const decoded = decodeDownlinkUnit(
      'a',
      packUnit({ linkClass: 'a', base: crowded, words: undefined, reply: undefined }),
    );
    expect(decoded.snapshot.error).toEqual(crowded.error);
    expect(decoded.snapshot.state).toBe('listening');
    expect(decoded.snapshot.nonce).toBe(crowded.nonce);
    expect(decoded.snapshot.last).toBeUndefined();
  });

  test('on the clean class, whose slot is larger, the same snapshot is sent whole', () => {
    const decoded = decodeDownlinkUnit(
      'clean',
      packUnit({ linkClass: 'clean', base: crowded, words: undefined, reply: undefined }),
    );
    expect(decoded.snapshot.last).toEqual(crowded.last);
  });
});

import { describe, expect, test } from 'bun:test';
import { decodeDownlinkUnit, type StreamSnapshot } from '../../../contract/index.ts';
import { NonceLedger, packUnit } from '../../../daemon/lib/stream/units.ts';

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

describe('NonceLedger: the proof wants a nonce issued after the pause', () => {
  const clock = { after: () => () => undefined };
  test('the very next nonce after the pause proves the phone, and one issued before it does not', async () => {
    const ledger = new NonceLedger();
    ledger.issue('aaaaaaaaaaaaaaaa');
    const pausedAfter = ledger.last;
    ledger.echo('aaaaaaaaaaaaaaaa'); // issued before the pause
    ledger.issue('bbbbbbbbbbbbbbbb');
    const waiting = ledger.proof(pausedAfter, clock);
    ledger.echo('bbbbbbbbbbbbbbbb'); // the next one: issued after the pause
    expect(await waiting).toBe(true);
  });
  test('an echo of a nonce issued before the pause is no proof', async () => {
    const ledger = new NonceLedger();
    ledger.issue('aaaaaaaaaaaaaaaa');
    const pausedAfter = ledger.last;
    ledger.echo('aaaaaaaaaaaaaaaa');
    const expiries: (() => void)[] = [];
    const waiting = ledger.proof(pausedAfter, {
      after: (_ms, fn) => {
        expiries.push(fn);
        return () => undefined;
      },
    });
    for (const expire of expiries) expire();
    expect(await waiting).toBe(false);
  });
});

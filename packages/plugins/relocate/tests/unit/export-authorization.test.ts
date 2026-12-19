import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { RelocateOffer } from '../../contract/index.ts';
import { ExportAuthorizations } from '../../daemon/lib/export-authorization.ts';

/** The cap the grants keep (64 in `export-authorization.ts`); one more than this evicts. */
const MAX_OPEN = 64;

const offerNumber = (n: number): RelocateOffer =>
  ({
    v: 1,
    offerId: `fy_relocate_offer_${String(n).padStart(16, '0')}`,
    daemonId: `fy_daemon_${'A'.repeat(43)}`,
    identityKey: 'key',
    publicKey: 'pub',
    expiresAt: '2026-11-06T09:05:00.000Z',
    signature: `sig${n}`,
  }) as RelocateOffer;

describe('the open export authorizations are bounded', () => {
  test('opening one past the cap drops the OLDEST grant and keeps the rest', () => {
    const grants = new ExportAuthorizations(fixedClock());
    for (let n = 0; n <= MAX_OPEN; n += 1) grants.grant('device-1', 'ferret-1', offerNumber(n));

    expect(grants.spend('device-1', 'ferret-1', offerNumber(0))).toBe(false);
    expect(grants.spend('device-1', 'ferret-1', offerNumber(1))).toBe(true);
    expect(grants.spend('device-1', 'ferret-1', offerNumber(MAX_OPEN))).toBe(true);
  });
});

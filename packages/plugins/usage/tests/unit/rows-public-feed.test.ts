import { describe, it } from 'bun:test';
import should from 'should';
import { type AccountUsage, UsageAccountViewSchema } from '../../contract/index.ts';
import { publicUsageRows } from '../../daemon/lib/usage/feed-policy.ts';

/**
 * The body `/usage` and `/metrics` serve to a caller with NO credential is one reading of every login's headroom and
 * nothing about when a login was read: `readAt` rides only on the authenticated view (`GET /v1/usage`).
 */
describe('the credential-less feed', () => {
  const row: AccountUsage = { agent: 'work', fiveHourPercent: 12, readAt: '2026-10-13T08:00:00.000Z' };

  it('should never carry readAt', () => {
    const rows = publicUsageRows([row]);
    should(rows[0]).not.have.property('readAt');
    should(rows[0]?.fiveHourPercent).equal(12);
  });

  it('should leave the authenticated view with readAt, as an optional instant', () => {
    should(UsageAccountViewSchema.parse(row).readAt).equal('2026-10-13T08:00:00.000Z');
    should(UsageAccountViewSchema.parse({ agent: 'work' })).not.have.property('readAt');
  });
});

import { describe, it } from 'bun:test';
import should from 'should';
import { WardenSelfWatchSchema, WardenStatusViewSchema } from '../../contract/index.ts';
import { ferretStatusView } from '../../daemon/lib/ferret-view.ts';
import { toWireStatus } from '../../daemon/lib/wire-map.ts';
import { enabled, harness, session } from './sweep-harness.ts';

const subject = async () => await harness({ config: enabled(), fleet: [session({ id: 'a' })] }).service.status();

describe('selfWatch on the Warden status', () => {
  it('should parse a status from an older daemon that has none, and one that has it', async () => {
    const base = toWireStatus(await subject());
    should('selfWatch' in base).be.false();
    const withIt = WardenStatusViewSchema.parse({
      ...base,
      selfWatch: { state: 'silent', since: '2026-12-21T22:00:00.000Z', sentence: 'No Warden sweep has finished.' },
    });
    should(withIt.selfWatch?.state).equal('silent');
  });

  it('should refuse a state it does not know, and an empty sentence', () => {
    should(WardenSelfWatchSchema.safeParse({ state: 'dead' }).success).be.false();
    should(WardenSelfWatchSchema.safeParse({ state: 'ok', sentence: '' }).success).be.false();
    should(WardenSelfWatchSchema.safeParse({ state: 'ok' }).success).be.true();
  });

  it('should carry the field through the owner’s wire view', async () => {
    const owner = { ...(await subject()), selfWatch: { state: 'failing' as const, sentence: 'Sweeps fail.' } };
    should(toWireStatus(owner).selfWatch).eql({ state: 'failing', sentence: 'Sweeps fail.' });
  });

  it('should never reach a ferret’s view', async () => {
    const owner = toWireStatus({
      ...(await subject()),
      selfWatch: { state: 'failing' as const, sentence: 'Sweeps fail.' },
    });
    should('selfWatch' in ferretStatusView(owner, { mayRead: () => true })).be.false();
  });
});

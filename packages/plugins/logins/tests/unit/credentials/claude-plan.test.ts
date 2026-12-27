/**
 * The plan a Claude credential file names, turned into OUR word (pro, max, ultra) and nothing raw. Every token below is fake.
 * "Max 20x" is called Ultra since 30 October and is 10 times Pro; Max is 5 times Pro (support.claude.com, read 26 Dec 2026).
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  claudePlanOf,
  decideHostClaudeStatus,
  localCredentialFacts,
  readClaudeAuthFacts,
} from '../../../daemon/lib/credentials/credential-status.ts';
import type { CredentialMaterial } from '../../../daemon/lib/shared/identity.ts';

const NOW = 1_786_000_000_000;
const found = (value: unknown): CredentialMaterial => ({ outcome: 'found', blob: JSON.stringify(value) });
const file = (patch: Record<string, unknown>) =>
  found({ claudeAiOauth: { accessToken: 'fake-a', refreshToken: 'fake-r', expiresAt: NOW + 3_600_000, ...patch } });

describe('claudePlanOf', () => {
  it('turns the file’s words into pro, max or ultra', () => {
    should(claudePlanOf({ subscriptionType: 'pro' })).equal('pro');
    should(claudePlanOf({ subscriptionType: 'Pro', rateLimitTier: 'default_claude_pro' })).equal('pro');
    should(claudePlanOf({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' })).equal('max');
    should(claudePlanOf({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' })).equal('ultra');
    should(claudePlanOf({ subscriptionType: 'ultra' })).equal('ultra');
    should(claudePlanOf({ subscriptionType: 'max', rateLimitTier: 'default_claude_ultra' })).equal('ultra');
  });
  it('says nothing for a plan it cannot place: Team, Enterprise, a Max with no tier, a new word, nothing', () => {
    should(claudePlanOf({ subscriptionType: 'team' })).equal(undefined);
    should(claudePlanOf({ subscriptionType: 'enterprise', rateLimitTier: 'default_claude_max_5x' })).equal(undefined);
    should(claudePlanOf({ subscriptionType: 'max' })).equal(undefined);
    should(claudePlanOf({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_7x' })).equal(undefined);
    should(claudePlanOf({ subscriptionType: 42, rateLimitTier: null })).equal(undefined);
    should(claudePlanOf({})).equal(undefined);
  });
});

describe('the plan in a Claude file’s facts', () => {
  it('rides along a healthy file and an ended one, and never carries the raw words', () => {
    const healthy = readClaudeAuthFacts(file({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' }));
    should(healthy).eql({ state: 'none', planType: 'ultra' });
    const ended = readClaudeAuthFacts(
      file({ subscriptionType: 'pro', loginEnded: 'time_limit', refreshToken: '', expiresAt: 0 }),
    );
    should(ended).eql({ state: 'ended', reason: 'time_limit', planType: 'pro' });
    should(JSON.stringify(healthy)).not.containEql('20x');
  });
  it('a file with no plan adds nothing to the kept facts; one with a plan keeps it', () => {
    should(localCredentialFacts('claude-code', file({}), 'fp').claude).equal(undefined);
    should(localCredentialFacts('claude-code', file({ subscriptionType: 'pro' }), 'fp').claude).eql({
      state: 'none',
      planType: 'pro',
    });
  });
  it('a host login says its plan in its status', () => {
    const facts = localCredentialFacts(
      'claude-code',
      file({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' }),
      'fp',
    );
    should(decideHostClaudeStatus(facts, NOW).planType).equal('max');
    should(decideHostClaudeStatus(localCredentialFacts('claude-code', file({}), 'fp'), NOW).planType).equal(undefined);
  });
});

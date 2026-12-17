/**
 * A login that ENDED, read from its own record: Claude Code blanks both tokens and writes `loginEnded` (MEASURED on
 * claude-4's file: `loginEnded: "time_limit"`, `refreshToken: ""`, `expiresAt: 0`); a Codex refresh refused for good ends a
 * Codex login. Every token below is fake.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { StoredCredentialResolution } from '../../../daemon/lib/credentials/credentials.ts';
import {
  CredentialStatusService,
  decideClaudeStatus,
  decideCodexStatus,
  InMemoryCredentialStatusStore,
  localCredentialFacts,
  localReadingAt,
  readClaudeAuthFacts,
  type CodexAuthFacts,
  type CredentialStatusPorts,
  type LocalCredentialFacts,
} from '../../../daemon/lib/credentials/credential-status.ts';
import type { CredentialMaterial } from '../../../daemon/lib/shared/identity.ts';

const NOW = 1_786_000_000_000;
const found = (value: unknown): CredentialMaterial => ({ outcome: 'found', blob: JSON.stringify(value) });
const nested = (patch: Record<string, unknown>) => ({
  claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: NOW + 3_600_000, ...patch },
});

describe('readClaudeAuthFacts', () => {
  it('claude-4’s file (loginEnded + blanked tokens + expiresAt 0) → ended time_limit', () => {
    const file = nested({ accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit' });
    should(readClaudeAuthFacts(found(file))).eql({ state: 'ended', reason: 'time_limit' });
  });

  it('the blanked shape alone (refreshToken "" beside expiresAt 0) → ended refresh_expired', () => {
    should(readClaudeAuthFacts(found(nested({ accessToken: '', refreshToken: '', expiresAt: 0 })))).eql({
      state: 'ended',
      reason: 'refresh_expired',
    });
  });

  it('a word outside the closed set is read as rejected; the closed words pass through', () => {
    should(readClaudeAuthFacts(found(nested({ loginEnded: 'something_new' })))).eql({
      state: 'ended',
      reason: 'rejected',
    });
    should(readClaudeAuthFacts(found(nested({ loginEnded: 'revoked' })))).eql({ state: 'ended', reason: 'revoked' });
  });

  it('a healthy file, a never-signed-in file (keys absent), an expired-but-refreshable one and unreadable material → none', () => {
    should(readClaudeAuthFacts(found(nested({})))).eql({ state: 'none' });
    should(readClaudeAuthFacts(found({ claudeAiOauth: {} }))).eql({ state: 'none' });
    should(readClaudeAuthFacts(found(nested({ expiresAt: 1 })))).eql({ state: 'none' });
    should(readClaudeAuthFacts({ outcome: 'absent' })).eql({ state: 'none' });
    should(readClaudeAuthFacts({ outcome: 'unreadable', reason: 'x' })).eql({ state: 'none' });
    should(readClaudeAuthFacts({ outcome: 'found', blob: 'not json' })).eql({ state: 'none' });
  });

  it('a top-level layout (no claudeAiOauth wrapper) is read the same way', () => {
    should(readClaudeAuthFacts(found({ refreshToken: '', expiresAt: 0 }))).eql({
      state: 'ended',
      reason: 'refresh_expired',
    });
  });
});

describe('decideClaudeStatus with an ended file', () => {
  const facts = localCredentialFacts(
    'claude',
    found(nested({ accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit' })),
    'fp',
  );
  const input = (patch: Record<string, unknown> = {}) => ({
    local: localReadingAt(facts, NOW),
    head: {},
    checking: false,
    now: NOW,
    endedReason: 'time_limit' as const,
    ...patch,
  });

  it('is Needs sign-in with the ended word, whatever else was concluded before', () => {
    const status = decideClaudeStatus(
      input({ head: { conclusion: { word: 'ready', reason: 'provider_accepted', at: NOW - 1_000 } } }),
    );
    should(status.word).equal('needs_sign_in');
    should(status.reason).equal('refresh_expired');
    should(status.ended).equal('time_limit');
  });

  it('"Checking" still wins while a check is in flight', () => {
    should(decideClaudeStatus(input({ checking: true })).word).equal('checking');
  });

  it('without an ended word, a blanked file is dead and dated (expiresAt 0, no refresh token), with no ended', () => {
    const { endedReason: _unused, ...rest } = input();
    const status = decideClaudeStatus(rest);
    should(status.reason).equal('access_expired_no_refresh');
    should(status.ended).be.undefined();
  });
});

describe('decideCodexStatus names an ended login when a refresh was refused for good', () => {
  const tokens: CodexAuthFacts = {
    state: 'tokens',
    hasAccess: true,
    hasRefresh: true,
    accessExpiresAt: NOW + 3_600_000,
    lastRefreshAt: NOW - 1_000,
  };
  const decide = (failure: 'expired' | 'revoked' | 'rejected') =>
    decideCodexStatus({
      facts: tokens,
      head: { codexFailure: { failure, at: NOW, lastRefreshAt: NOW - 1_000 } },
      checking: false,
      now: NOW,
    });

  it('expired → refresh_expired, revoked → revoked, rejected → rejected', () => {
    should(decide('expired').ended).equal('refresh_expired');
    should(decide('revoked').ended).equal('revoked');
    should(decide('rejected').ended).equal('rejected');
    should(decide('expired').word).equal('needs_sign_in');
  });

  it('a healthy Codex login has no ended word', () => {
    should(decideCodexStatus({ facts: tokens, head: {}, checking: false, now: NOW }).ended).be.undefined();
  });
});

describe('CredentialStatusService.healthRead', () => {
  const resolution: StoredCredentialResolution = {
    harness: 'claude',
    store: 'ferretry',
    secureStorage: '/fy/credentials/claude-4',
    storageDirectory: '/fy/credentials/claude-4',
    credentialFile: '/fy/credentials/claude-4/.credentials.json',
    ownedDirectory: '/fy/credentials/claude-4',
  };

  it('reads the store ONCE, decides from those facts, and shows an ended login as Needs sign-in', async () => {
    let reads = 0;
    let network = 0;
    const material = found(nested({ accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit' }));
    const ports: CredentialStatusPorts = {
      local: async (stored): Promise<LocalCredentialFacts> => {
        reads += 1;
        return localCredentialFacts(stored.harness, material, 'fp');
      },
      passiveUsage: async () => undefined,
      activeUsage: async () => {
        network += 1;
        throw new Error('no network on a health read');
      },
      refresh: {
        refresh: async () => {
          network += 1;
          return { outcome: 'unavailable', reason: 'no' };
        },
      },
      heads: new InMemoryCredentialStatusStore(),
      now: () => NOW,
      usageIntervalMs: 60_000,
    };
    const service = new CredentialStatusService(ports);
    const { view, local } = await service.healthRead({ id: 'claude-4', resolution });
    should(reads).equal(1);
    should(network).equal(0);
    should(view.status.word).equal('needs_sign_in');
    should(view.status.ended).equal('time_limit');
    should(local?.claude).eql({ state: 'ended', reason: 'time_limit' });
  });

  it('a login with no store to read answers its storeless status and no facts', async () => {
    const service = new CredentialStatusService({
      local: async () => {
        throw new Error('never');
      },
      passiveUsage: async () => undefined,
      activeUsage: async () => {
        throw new Error('never');
      },
      refresh: { refresh: async () => ({ outcome: 'unavailable', reason: 'no' }) },
      heads: new InMemoryCredentialStatusStore(),
      now: () => NOW,
      usageIntervalMs: 60_000,
    });
    const { view, local } = await service.healthRead({
      id: 'env',
      resolution: { harness: 'claude', store: 'environment', env: {} },
    });
    should(view.status.word).equal('ready');
    should(local).be.undefined();
  });
});

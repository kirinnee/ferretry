/**
 * A Claude login kept in the person's own terminal (`store: host`) is judged by the SAME rule as any other Claude login:
 * its credential file's expiry and ended shape are read (never a token), so a dead host login is Needs sign-in, not Ready.
 * Shapes are those MEASURED on a real host file: `expiresAt: 0`, `refreshToken: ""`, `loginEnded: "time_limit"`.
 * Every token below is fake.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  CredentialStatusService,
  decideHostClaudeStatus,
  InMemoryCredentialStatusStore,
  localCredentialFacts,
  type CredentialStatusPorts,
  type HostCredentialFacts,
} from '../../../daemon/lib/credentials/credential-status.ts';
import type { CredentialMaterial } from '../../../daemon/lib/shared/identity.ts';

const NOW = 1_786_000_000_000;
const found = (value: unknown): CredentialMaterial => ({ outcome: 'found', blob: JSON.stringify(value) });
const oauth = (patch: Record<string, unknown>) =>
  found({
    claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: NOW + 3_600_000, ...patch },
  });

const DEAD_ENDED = oauth({ accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit' });
const DEAD_BLANKED = oauth({ accessToken: '', refreshToken: '', expiresAt: 0 });
const EXPIRED_NO_REFRESH = oauth({ refreshToken: '', expiresAt: NOW - 1_000 });
const EXPIRED_REFRESHABLE = oauth({ expiresAt: NOW - 1_000 });
const LIVE = oauth({});

const read = (material: CredentialMaterial): HostCredentialFacts => ({
  outcome: 'found',
  facts: localCredentialFacts('claude', material, undefined),
});

const decide = (material: CredentialMaterial) =>
  decideHostClaudeStatus(localCredentialFacts('claude', material, undefined), NOW);

describe('decideHostClaudeStatus', () => {
  it("expiresAt 0 with Claude Code's ended shape needs sign-in, with the ended word", () => {
    should(decide(DEAD_ENDED)).match({ word: 'needs_sign_in', reason: 'refresh_expired', ended: 'time_limit' });
  });

  it('a blanked file (refreshToken "" and expiresAt 0) needs sign-in', () => {
    should(decide(DEAD_BLANKED)).match({ word: 'needs_sign_in', reason: 'refresh_expired' });
  });

  it('a past expiry with no refresh token needs sign-in and names the instant', () => {
    should(decide(EXPIRED_NO_REFRESH)).match({
      word: 'needs_sign_in',
      reason: 'access_expired_no_refresh',
      since: NOW - 1_000,
    });
  });

  it('a past expiry that CAN refresh is still Ready: Claude Code renews it on its next start', () => {
    should(decide(EXPIRED_REFRESHABLE)).match({ word: 'ready', reason: 'host_terminal' });
  });

  it('a token with no refresh that is still valid for 30 seconds is Ready: the boundary is the exact expiry, not a minute early', () => {
    should(decide(oauth({ refreshToken: '', expiresAt: NOW + 30_000 }))).match({
      word: 'ready',
      reason: 'host_terminal',
    });
    should(decide(oauth({ refreshToken: '', expiresAt: NOW + 1 }))).match({ word: 'ready', reason: 'host_terminal' });
  });

  it('a token with no refresh whose expiry is exactly now is signed out', () => {
    should(decide(oauth({ refreshToken: '', expiresAt: NOW }))).match({
      word: 'needs_sign_in',
      reason: 'access_expired_no_refresh',
      since: NOW,
    });
  });

  it('a nested expiresAt of 0 with the tokens omitted is signed out, not Ready', () => {
    should(decide(found({ claudeAiOauth: { expiresAt: 0 } }))).match({ word: 'needs_sign_in', since: 0 });
    should(decide(found({ claudeAiOauth: { expiresAt: 0 } }))).not.have.property('ended');
  });

  it('a flat expiresAt of 0 with the tokens omitted is signed out too', () => {
    should(decide(found({ expiresAt: 0 }))).match({ word: 'needs_sign_in' });
  });

  it('a login file with no expiry and no tokens (never signed in) is still not condemned', () => {
    should(decide(found({ claudeAiOauth: {} }))).match({ word: 'ready', reason: 'host_terminal' });
  });

  it('a live login is Ready', () => {
    should(decide(LIVE)).match({ word: 'ready', reason: 'host_terminal' });
  });

  it('a file that is not a Claude OAuth login (an API key user) is never condemned for it', () => {
    should(decide(found({ somethingElse: true }))).match({ word: 'ready', reason: 'host_terminal' });
  });

  it('a file that cannot be parsed condemns nothing', () => {
    should(decide({ outcome: 'found', blob: 'not json' })).match({ word: 'ready', reason: 'host_terminal' });
  });
});

describe('CredentialStatusService on a Claude login kept in the terminal', () => {
  const host = { id: 'claude-host', resolution: { harness: 'claude', store: 'host', unavailable: 'x' } } as const;
  const service = (hostFacts: CredentialStatusPorts['hostFacts']) =>
    new CredentialStatusService({
      local: async () => {
        throw new Error('a host login has no owned store');
      },
      passiveUsage: async () => undefined,
      activeUsage: async () => {
        throw new Error('no network');
      },
      refresh: { refresh: async () => ({ outcome: 'unavailable', reason: 'no' }) },
      heads: new InMemoryCredentialStatusStore(),
      ...(hostFacts === undefined ? {} : { hostFacts }),
      now: () => NOW,
      usageIntervalMs: 60_000,
    });

  it('shows a dead host login as Needs sign-in from view, observe and healthRead alike', async () => {
    const s = service(async () => read(DEAD_ENDED));
    should((await s.view(host)).status).match({ word: 'needs_sign_in', ended: 'time_limit' });
    should((await s.observe(host)).status.word).equal('needs_sign_in');
    should((await s.healthRead(host)).view.status.word).equal('needs_sign_in');
  });

  it('shows a live host login as Ready', async () => {
    should((await service(async () => read(LIVE)).view(host)).status).match({ word: 'ready', reason: 'host_terminal' });
  });

  it("keeps today's Ready when the file is absent (macOS keeps it in the keychain), unreadable, or the read throws", async () => {
    for (const reader of [
      async () => ({ outcome: 'absent' }) as const,
      async () => ({ outcome: 'unreadable', reason: 'no' }) as const,
      async () => {
        throw new Error('refused');
      },
    ])
      should((await service(reader).view(host)).status).match({ word: 'ready', reason: 'host_terminal' });
  });

  it("keeps today's Ready when no host reader is wired, and for a Codex host login", async () => {
    should((await service(undefined).view(host)).status.reason).equal('host_terminal');
    const codex = { id: 'codex-host', resolution: { harness: 'codex', store: 'host', unavailable: 'x' } } as const;
    should((await service(async () => read(DEAD_ENDED)).view(codex)).status.reason).equal('host_terminal');
  });
});

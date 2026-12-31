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
  HOST_FILE_READ_MS,
  usageStillRunning,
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

describe('what is left on a sign-in kept in the terminal', () => {
  const HOUR = 3_600_000;
  const subject = (harness: 'claude' | 'codex') =>
    ({ id: `${harness}-host`, resolution: { harness, store: 'host', unavailable: 'x' } }) as const;
  const world = (hostUsage?: CredentialStatusPorts['hostUsage'], heads = new InMemoryCredentialStatusStore()) => {
    let now = NOW;
    const service = new CredentialStatusService({
      local: async () => {
        throw new Error('a host login has no owned store');
      },
      passiveUsage: async () => undefined,
      activeUsage: async () => {
        throw new Error('no network');
      },
      refresh: { refresh: async () => ({ outcome: 'unavailable', reason: 'no' }) },
      heads,
      ...(hostUsage === undefined ? {} : { hostUsage }),
      now: () => now,
      usageIntervalMs: 60_000,
    });
    return { service, at: (next: number) => (now = next) };
  };
  const reading = (usedPercent: number, resetAt?: number) => ({
    source: 'anthropic-usage' as const,
    at: NOW,
    fiveHour: { usedPercent, ...(resetAt === undefined ? {} : { resetAt }) },
  });

  it('should be read by its own door only: neither the usage pass nor a check a start shares ever asks', async () => {
    const asked: string[] = [];
    const { service } = world(async harness => {
      asked.push(harness);
      return reading(42);
    });
    for (const harness of ['claude', 'codex'] as const) {
      await service.observe(subject(harness));
      await service.checkNow(subject(harness));
      await service.view(subject(harness));
    }
    should(asked).eql([]);
    should((await service.readHostUsage(subject('codex'), 'person')).usage.fiveHour).eql({ usedPercent: 42 });
    should(asked).eql(['codex']);
  });

  it('should let login files ask once in ten minutes for each tool, whatever they are called, and a person always', async () => {
    const asked: string[] = [];
    const { service, at } = world(async harness => {
      asked.push(harness);
      return reading(42);
    });
    const named = (id: string, harness: 'claude' | 'codex' = 'claude') => ({ ...subject(harness), id });
    await Promise.all(['one', 'two'].map(async id => await service.readHostUsage(named(id), 'file')));
    for (const id of ['one', 'three', 'one']) await service.readHostUsage(named(id), 'file');
    should(asked).eql(['claude']);
    await service.readHostUsage(named('four', 'codex'), 'file');
    should(asked).eql(['claude', 'codex']);

    at(NOW + HOST_FILE_READ_MS - 1);
    await service.readHostUsage(named('one'), 'file');
    should(asked).have.length(2);
    await service.readHostUsage(named('one'), 'person');
    should(asked).have.length(3);
    // A person's read counts too: ten minutes from THAT one.
    at(NOW + HOST_FILE_READ_MS);
    await service.readHostUsage(named('one'), 'file');
    should(asked).have.length(3);
    at(NOW + 2 * HOST_FILE_READ_MS);
    await service.readHostUsage(named('one'), 'file');
    should(asked).have.length(4);
  });

  it('should drop the last numbers when a read brings none or fails (the terminal may hold another account now), and never touch the status', async () => {
    for (const second of [async () => undefined, async () => await Promise.reject(new Error('fake-access'))]) {
      const answers = [async () => reading(100), second];
      const { service } = world(async () => await (answers.shift() ?? (async () => undefined))());
      const first = await service.readHostUsage(subject('claude'), 'person');
      should(first.usage.fiveHour).eql({ usedPercent: 100 });
      const after = await service.readHostUsage(subject('claude'), 'person');
      should(after.usage).eql({ fiveHour: {}, weekly: {} });
      should((await service.view(subject('claude'))).usage).eql({ fiveHour: {}, weekly: {} });
      should(after.status).match({ word: 'ready', reason: 'host_terminal' });
      should(after.status).not.have.property('lastCheckedAt');
    }
  });

  it('should keep the number by tool: every login on that sign-in shows it, and no other login ever does', async () => {
    const heads = new InMemoryCredentialStatusStore();
    // The login "work" was one Ferretry keeps, at 100%; its file now says it is the terminal's (same id).
    await heads.write('work', { activeUsage: reading(100) });
    const { service } = world(async () => reading(42), heads);
    const work = { ...subject('claude'), id: 'work' };
    should((await service.view(work)).usage).eql({ fiveHour: {}, weekly: {} });

    await service.readHostUsage(subject('claude'), 'person');
    should((await service.view(work)).usage.fiveHour).eql({ usedPercent: 42 });
    should((await service.view(subject('codex'))).usage).eql({ fiveHour: {}, weekly: {} });
    // And the terminal's number is written under no login's name.
    should((await heads.read('claude-host'))?.activeUsage).be.undefined();
    should((await heads.read('work'))?.activeUsage).eql(reading(100));
  });

  it('should do nothing for a login of another kind, or where nothing reads it', async () => {
    const { service } = world();
    should((await service.readHostUsage(subject('claude'), 'person')).usage).eql({ fiveHour: {}, weekly: {} });
  });

  it('should show a window only until it resets, so an old "100%" ends with it', async () => {
    const { service, at } = world(async () => reading(100, NOW + HOUR));
    await service.readHostUsage(subject('claude'), 'person');
    at(NOW + HOUR - 1);
    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(100);
    at(NOW + HOUR);
    should((await service.view(subject('claude'))).usage).eql({ fiveHour: {}, weekly: {} });
  });

  it('should end a window whose company named no reset after its own length', () => {
    const both = { source: 'codex-usage' as const, at: NOW, fiveHour: { usedPercent: 1 }, weekly: { usedPercent: 2 } };
    should(usageStillRunning(both, NOW + 5 * HOUR - 1)).eql(both);
    should(usageStillRunning(both, NOW + 5 * HOUR)).eql({ source: 'codex-usage', at: NOW, weekly: { usedPercent: 2 } });
    should(usageStillRunning(both, NOW + 7 * 24 * HOUR)).eql({ source: 'codex-usage', at: NOW });
    should(usageStillRunning(undefined, NOW)).be.undefined();
  });
});

describe('a login read just before a move (the Warden asks for a target\u2019s number)', () => {
  const MINUTE = 60_000;
  const reading = (usedPercent: number) => ({
    source: 'anthropic-usage' as const,
    at: NOW,
    fiveHour: { usedPercent },
  });
  const hostSubject = (id: string, harness: 'claude' | 'codex' = 'claude') =>
    ({ id, resolution: { harness, store: 'host', unavailable: 'x' } }) as const;
  const keptSubject = (id: string) =>
    ({
      id,
      resolution: {
        harness: 'claude',
        store: 'ferretry',
        secureStorage: `/fy/credentials/${id}`,
        storageDirectory: `/fy/credentials/${id}`,
        credentialFile: `/fy/credentials/${id}/.credentials.json`,
        ownedDirectory: `/fy/credentials/${id}`,
      },
    }) as const;
  const world = () => {
    let now = NOW;
    const asked: string[] = [];
    const heads = new InMemoryCredentialStatusStore();
    const service = new CredentialStatusService({
      local: async () => localCredentialFacts('claude', { outcome: 'absent' }, undefined),
      passiveUsage: async () => undefined,
      activeUsage: async resolution => {
        asked.push(`free:${'storageDirectory' in resolution ? resolution.storageDirectory : '?'}`);
        return {
          // A real number (a short window that still runs): a read that brought none is asked again at once, and this one is not.
          result: {
            usageBased: true,
            ok: true,
            credentialSignal: 'ok',
            shortWindow: { usedPercent: 77, resetAt: NOW + 3_600_000 },
          },
          local: localCredentialFacts('claude', { outcome: 'absent' }, undefined),
        } as never;
      },
      hostUsage: async harness => {
        asked.push(`host:${harness}`);
        return reading(55);
      },
      refresh: {
        refresh: async () => {
          asked.push('REFRESH');
          return { outcome: 'unavailable', reason: 'no' };
        },
      },
      heads,
      now: () => now,
      usageIntervalMs: 60_000,
    });
    return { service, asked, heads, at: (next: number) => (now = next) };
  };

  it('should never read the terminal\u2019s own sign-in, whoever asks and however long since, and refresh nothing', async () => {
    const { service, asked, at } = world();
    for (const id of ['one', 'two'])
      should((await service.readForMove(hostSubject(id))).usage).eql({ fiveHour: {}, weekly: {} });
    at(NOW + 24 * 60 * MINUTE);
    await service.readForMove(hostSubject('one', 'codex'));
    should(asked).eql([]);
  });

  it('should read one of Ferretry\u2019s own logins once a minute with the free read only, and never refresh a token', async () => {
    const { service, asked, at } = world();
    await service.readForMove(keptSubject('claude-b'));
    await Promise.all([service.readForMove(keptSubject('claude-b')), service.readForMove(keptSubject('claude-b'))]);
    should(asked).eql(['free:/fy/credentials/claude-b']);
    await service.readForMove(keptSubject('claude-c'));
    should(asked).eql(['free:/fy/credentials/claude-b', 'free:/fy/credentials/claude-c']);
    at(NOW + MINUTE);
    await service.readForMove(keptSubject('claude-b'));
    should(asked).have.length(3);
    should(asked).not.containEql('REFRESH');
  });

  it('should keep the number a move asked for under the login it was asked about, so the next read of that login has it', async () => {
    const { service, heads } = world();
    await service.readForMove(keptSubject('claude-b'));
    should(await heads.read('claude-b')).not.be.undefined();
    should(await heads.read('[object Object]')).be.undefined();
  });

  it('should be asked for by nothing else: the usage pass and Check now never read the terminal\u2019s sign-in', async () => {
    const { service, asked } = world();
    await service.observe(hostSubject('one'));
    await service.checkNow(hostSubject('one'));
    should(asked).eql([]);
  });
});

describe('hostClaudeHealth: the terminal sign-in as the health job looks at it (read only, for the mark)', () => {
  const svc = (hostFacts: CredentialStatusPorts['hostFacts']) =>
    new CredentialStatusService({
      local: async () => {
        throw new Error('a host login has no owned store');
      },
      passiveUsage: async () => undefined,
      activeUsage: async () => {
        throw new Error('no network');
      },
      refresh: {
        refresh: async () => {
          throw new Error('a terminal login is never refreshed');
        },
      },
      heads: new InMemoryCredentialStatusStore(),
      ...(hostFacts === undefined ? {} : { hostFacts }),
      now: () => NOW,
      usageIntervalMs: 60_000,
    });

  it('a file that PROVES it ended is ended, with the reason in it and a proof with no token in it', async () => {
    const look = await svc(async () => read(DEAD_ENDED)).hostClaudeHealth();
    should(look).match({ kind: 'ended', reason: 'time_limit' });
    should(JSON.stringify(look)).not.match(/fake-/u);
  });

  it('a token past its end with nothing to renew it is ended as a refresh that cannot happen', async () => {
    should(await svc(async () => read(EXPIRED_NO_REFRESH)).hostClaudeHealth()).match({
      kind: 'ended',
      reason: 'refresh_expired',
    });
  });

  it('the same proof reads the same twice; a changed file reads differently', async () => {
    const first = await svc(async () => read(EXPIRED_NO_REFRESH)).hostClaudeHealth();
    const again = await svc(async () => read(EXPIRED_NO_REFRESH)).hostClaudeHealth();
    const other = await svc(async () => read(oauth({ refreshToken: '', expiresAt: NOW - 2_000 }))).hostClaudeHealth();
    should(first).eql(again);
    should(first).not.eql(other);
  });

  it('a rejected but refreshable file and a live file are alive, never ended', async () => {
    for (const material of [EXPIRED_REFRESHABLE, LIVE])
      should(await svc(async () => read(material)).hostClaudeHealth()).eql({ kind: 'alive' });
  });

  it('a file with no OAuth sign-in in it, or an empty login, says nothing: unknown, so it neither marks nor clears', async () => {
    for (const material of [found({ somethingElse: true }), found({ claudeAiOauth: {} })])
      should(await svc(async () => read(material)).hostClaudeHealth()).eql({ kind: 'unknown' });
  });

  it('absent (the macOS keychain), unreadable, a throwing reader, an unparseable file and no reader at all are unknown, not alive', async () => {
    for (const reader of [
      async () => ({ outcome: 'absent' }) as const,
      async () => ({ outcome: 'unreadable', reason: 'no' }) as const,
      async () => {
        throw new Error('refused');
      },
    ])
      should(await svc(reader).hostClaudeHealth()).eql({ kind: 'unknown' });
    should(await svc(undefined).hostClaudeHealth()).eql({ kind: 'unknown' });
    // a half-written file (cut JSON) is not provably dead and not good: it says nothing
    should(
      await svc(async () => read({ outcome: 'found', blob: '{"claudeAiOauth":{"accessTo' })).hostClaudeHealth(),
    ).eql({
      kind: 'unknown',
    });
    should(await svc(async () => read({ outcome: 'found', blob: 'not json' })).hostClaudeHealth()).eql({
      kind: 'unknown',
    });
  });
});

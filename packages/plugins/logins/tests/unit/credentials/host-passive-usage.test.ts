/**
 * A Claude login kept in the terminal (`store: host`) shows the number its ferrets' status line wrote for it, while the terminal
 * still holds the sign-in that number was taken under: the list, the Warden's near-limit reading and a move all read it from here.
 * Another sign-in, or one nobody can show is the same, shows no number (unknown moves nobody). Every token below is fake.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { signInDigestOf } from '../../../daemon/adapters/credentials/host-claude-file.ts';
import {
  CredentialStatusService,
  type CredentialStatusPorts,
  type HostCredentialFacts,
  InMemoryCredentialStatusStore,
  localCredentialFacts,
} from '../../../daemon/lib/credentials/credential-status.ts';
import type { PassiveUsageRecord } from '../../../daemon/lib/credentials/usage.ts';

const NOW = 1_786_000_000_000;
const HOUR = 3_600_000;
const unknown = { fiveHour: {}, weekly: {} };

const passive = (usedPercent: number, patch: Partial<PassiveUsageRecord> = {}): PassiveUsageRecord => ({
  version: 1,
  source: 'claude-statusline',
  at: NOW - 60_000,
  fiveHour: { usedPercent, resetAt: NOW + HOUR },
  ...patch,
});

/** What the terminal's file says now, reduced as the adapter reduces it: its facts and a digest of the sign-in. */
const terminal = (signIn: string | undefined): HostCredentialFacts => ({
  outcome: 'found',
  facts: localCredentialFacts(
    'claude',
    {
      outcome: 'found',
      blob: JSON.stringify({ claudeAiOauth: { accessToken: 'fake', refreshToken: 'fake', expiresAt: NOW + HOUR } }),
    },
    undefined,
  ),
  ...(signIn === undefined ? {} : { signIn }),
});

/** The adapter's rule, in memory: a number belongs to the digest it was taken under; another digest removes it. */
function folder(initial: { signIn?: string; record?: PassiveUsageRecord }) {
  const kept = { ...initial };
  const calls: string[] = [];
  const ports: Pick<CredentialStatusPorts, 'hostPassiveUsage' | 'rebasePassiveUsage'> = {
    hostPassiveUsage: async (_subject, signIn) => {
      calls.push(`passive:${signIn ?? 'none'}`);
      if (signIn === undefined) return undefined;
      if (kept.signIn !== signIn) {
        kept.signIn = signIn;
        delete kept.record;
        return undefined;
      }
      return kept.record;
    },
    rebasePassiveUsage: async (_subject, record) => {
      calls.push('rebase');
      kept.record = record;
    },
  };
  return { kept, calls, ports };
}

const subject = (harness: 'claude' | 'codex') =>
  ({ id: `${harness}-host`, resolution: { harness, store: 'host', unavailable: 'x' } }) as const;

function world(options: {
  readonly hostFacts?: () => Promise<HostCredentialFacts>;
  readonly hostUsage?: CredentialStatusPorts['hostUsage'];
  readonly folder?: ReturnType<typeof folder>;
}) {
  let now = NOW;
  const service = new CredentialStatusService({
    local: async () => {
      throw new Error('a host login has no owned store');
    },
    passiveUsage: async () => {
      throw new Error('a host login has no store of ours to read a passive number from');
    },
    activeUsage: async () => {
      throw new Error('no network');
    },
    refresh: { refresh: async () => ({ outcome: 'unavailable', reason: 'no' }) },
    heads: new InMemoryCredentialStatusStore(),
    ...(options.hostFacts === undefined ? {} : { hostFacts: options.hostFacts }),
    ...(options.hostUsage === undefined ? {} : { hostUsage: options.hostUsage }),
    ...(options.folder === undefined ? {} : options.folder.ports),
    now: () => now,
    usageIntervalMs: 60_000,
  });
  return { service, at: (next: number) => (now = next) };
}

describe('the status line number of a sign-in kept in the terminal', () => {
  it('should show the number its status line wrote, while the terminal holds the sign-in it was taken under', async () => {
    const f = folder({ signIn: 'aaaa', record: passive(64) });
    const { service } = world({ hostFacts: async () => terminal('aaaa'), folder: f });

    const view = await service.view(subject('claude'));

    should(view.usage.fiveHour).eql({ usedPercent: 64, resetAt: NOW + HOUR });
    should(view.usage.source).equal('claude-statusline');
  });

  it('should show no number once its window has reset: unknown, never 0', async () => {
    const f = folder({ signIn: 'aaaa', record: passive(96) });
    const { service, at } = world({ hostFacts: async () => terminal('aaaa'), folder: f });
    at(NOW + HOUR + 1);

    should((await service.view(subject('claude'))).usage).eql(unknown);
  });

  it('should drop the old account\u2019s number when another one signs in, and take the lower number of the new one', async () => {
    const f = folder({ signIn: 'aaaa', record: passive(96) });
    let signIn = 'aaaa';
    const { service } = world({ hostFacts: async () => terminal(signIn), folder: f });
    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(96);

    signIn = 'bbbb';
    should((await service.view(subject('claude'))).usage).eql(unknown);
    // The new account's status line writes its own, lower number; nothing holds the old one over it.
    f.kept.record = passive(12, { at: NOW - 1_000 });
    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(12);
  });

  it('should show no number when it cannot be told whether it is the same sign-in', async () => {
    for (const hostFacts of [
      async () => terminal(undefined),
      async () => ({ outcome: 'absent' }) as const,
      async () => ({ outcome: 'unreadable', reason: 'no' }) as const,
      async () => await Promise.reject(new Error('refused')),
    ]) {
      const f = folder({ signIn: 'aaaa', record: passive(96) });
      const { service } = world({ hostFacts, folder: f });
      should((await service.view(subject('claude'))).usage).eql(unknown);
      // Nothing changed in the folder for a sign-in nobody could read: the number is there when the file can be read again.
      should(f.kept.record).eql(passive(96));
    }
  });

  it('should keep the number across a restart: a new service over the same folder shows it again', async () => {
    const f = folder({ signIn: 'aaaa', record: passive(64) });
    const first = world({ hostFacts: async () => terminal('aaaa'), folder: f });
    should((await first.service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(64);

    const second = world({ hostFacts: async () => terminal('aaaa'), folder: f });
    should((await second.service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(64);
  });

  it('should take the newer of the status line number and the last Check now', async () => {
    const f = folder({ signIn: 'aaaa', record: passive(64, { at: NOW - 600_000 }) });
    const { service } = world({
      hostFacts: async () => terminal('aaaa'),
      hostUsage: async () => ({
        source: 'anthropic-usage',
        at: NOW - 1_000,
        fiveHour: { usedPercent: 70, resetAt: NOW + HOUR },
      }),
      folder: f,
    });

    const checked = await service.readHostUsage(subject('claude'), 'person');

    should(checked.usage.fiveHour.usedPercent).equal(70);
    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(70);
  });

  it('should let a real Check now that finds a LOWER number of the same window take the status line number\u2019s place', async () => {
    const f = folder({ signIn: 'aaaa', record: passive(96, { at: NOW - 600_000 }) });
    const { service } = world({
      hostFacts: async () => terminal('aaaa'),
      hostUsage: async () => ({
        source: 'anthropic-usage',
        at: NOW,
        fiveHour: { usedPercent: 40, resetAt: NOW + HOUR },
      }),
      folder: f,
    });

    await service.readHostUsage(subject('claude'), 'person');

    should(f.kept.record?.fiveHour?.usedPercent).equal(40);
    should(f.calls).containEql('rebase');
  });

  it('should read no token and make no call: the digest and the folder\u2019s numbers only', async () => {
    const f = folder({ signIn: 'aaaa', record: passive(64) });
    // activeUsage and the owned store both throw above: any read of a token or any call would fail this view.
    const { service } = world({ hostFacts: async () => terminal('aaaa'), folder: f });

    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(64);
    should((await service.observe(subject('claude'))).usage.fiveHour.usedPercent).equal(64);
  });

  it('should leave a Codex sign-in of the terminal as it is: no status line number is read for it', async () => {
    const f = folder({ signIn: 'aaaa', record: passive(96) });
    const { service } = world({ hostFacts: async () => terminal('aaaa'), folder: f });

    should((await service.view(subject('codex'))).usage).eql(unknown);
    should(f.calls).eql([]);
  });

  it('should do nothing where nothing reads it (no folder port wired)', async () => {
    const { service } = world({ hostFacts: async () => terminal('aaaa') });

    should((await service.view(subject('claude'))).usage).eql(unknown);
  });
});

describe('the digest of the terminal\u2019s sign-in', () => {
  const file = (refreshToken: unknown) => JSON.stringify({ claudeAiOauth: { accessToken: 'fake-a', refreshToken } });

  it('should be sixteen hex characters that contain no part of a token, the same for the same sign-in', () => {
    const digest = signInDigestOf(file('fake-refresh-one'));

    should(digest).match(/^[0-9a-f]{16}$/u);
    should(digest).equal(signInDigestOf(file('fake-refresh-one')));
    should(file('fake-refresh-one')).not.containEql(String(digest));
  });

  it('should differ for another sign-in, and be nothing when the file names no renewal token or is no JSON', () => {
    should(signInDigestOf(file('fake-refresh-two'))).not.equal(signInDigestOf(file('fake-refresh-one')));
    should(signInDigestOf(file(''))).be.undefined();
    should(signInDigestOf(file(undefined))).be.undefined();
    should(signInDigestOf('not json')).be.undefined();
    should(signInDigestOf('null')).be.undefined();
  });
});

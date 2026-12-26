/**
 * A Claude login kept in the terminal (`store: host`) shows the number its ferrets' status line wrote for it, while the terminal
 * still holds the sign-in that number was taken under: the list, the Warden's near-limit reading and a move all read it from here.
 * Another sign-in, or one nobody can show is the same, shows no number (unknown moves nobody). Every token below is fake.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { signInDigestOf } from '../../../daemon/adapters/credentials/host-claude-file.ts';
import { lookAtHostPassive, type SeenSignIn } from '../../../daemon/lib/credentials/host-sign-in.ts';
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

/** The adapter's step, in memory: the same rule over a folder that holds `seen-sign-in.json` and `usage.json`. */
function folder(initial: { seen?: SeenSignIn; record?: PassiveUsageRecord }, now: () => number) {
  const kept = { ...initial };
  const calls: string[] = [];
  const ports: Pick<CredentialStatusPorts, 'hostPassiveUsage' | 'rebasePassiveUsage'> = {
    hostPassiveUsage: async (_subject, signIn, proof) => {
      calls.push(`passive:${signIn}${proof === undefined ? '' : ':proof'}`);
      const look = lookAtHostPassive({ kept: kept.seen, signIn, record: kept.record, proof, now: now() });
      if (look.write) kept.seen = look.seen;
      if (look.refuse) delete kept.record;
      return look.record;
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

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const seenFor = (signIn: string, record: PassiveUsageRecord): SeenSignIn => ({
  format: 1,
  signIn,
  counted: [{ resetAt: record.fiveHour?.resetAt ?? NOW + HOUR, usedPercent: record.fiveHour?.usedPercent ?? 0 }],
  before: [],
  settled: false,
});

function world(options: {
  readonly hostFacts?: () => Promise<HostCredentialFacts>;
  readonly hostUsage?: CredentialStatusPorts['hostUsage'];
  readonly folder?: { seen?: SeenSignIn; record?: PassiveUsageRecord };
  readonly ports?: Partial<CredentialStatusPorts>;
}) {
  const clock = { now: NOW };
  const kept = options.folder === undefined ? undefined : folder(options.folder, () => clock.now);
  const service = (() =>
    new CredentialStatusService({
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
      ...(kept === undefined ? {} : kept.ports),
      ...(options.ports ?? {}),
      now: () => clock.now,
      usageIntervalMs: 60_000,
    }))();
  return { service, kept, at: (next: number) => (clock.now = next) };
}

describe('the status line number of a sign-in kept in the terminal', () => {
  it('(1) should show the number its status line wrote, while the terminal holds the sign-in it was taken under', async () => {
    const { service } = world({
      hostFacts: async () => terminal(A),
      folder: { seen: seenFor(A, passive(64)), record: passive(64) },
    });

    const view = await service.view(subject('claude'));

    should(view.usage.fiveHour).eql({ usedPercent: 64, resetAt: NOW + HOUR });
    should(view.usage.source).equal('claude-statusline');
  });

  it('(3) should show no number once its window has reset: unknown, never 0', async () => {
    const { service, at } = world({
      hostFacts: async () => terminal(A),
      folder: { seen: seenFor(A, passive(96)), record: passive(96) },
    });
    at(NOW + HOUR + 1);

    should((await service.view(subject('claude'))).usage).eql(unknown);
  });

  it('(4/a) should drop the old account\u2019s number when another one signs in, not take it back from an idle redraw, and show the new one\u2019s lower number', async () => {
    let signIn = A;
    const { service, kept } = world({
      hostFacts: async () => terminal(signIn),
      folder: { seen: seenFor(A, passive(96)), record: passive(96) },
    });
    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(96);

    signIn = B;
    // an idle ferret of the old account draws its status line again: the same 96, a new time
    if (kept !== undefined) kept.kept.record = passive(96, { at: NOW - 10 });
    should((await service.view(subject('claude'))).usage).eql(unknown);
    should(kept?.kept.record).be.undefined();
    // the new account's own, lower number with an EARLIER reset lands in the emptied file
    if (kept !== undefined)
      kept.kept.record = passive(12, { at: NOW, fiveHour: { usedPercent: 12, resetAt: NOW + HOUR / 2 } });
    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(12);
  });

  it('should show no number, and change nothing, when it cannot be told which sign-in it is', async () => {
    for (const hostFacts of [
      async () => terminal(undefined),
      async () => ({ outcome: 'absent' }) as const,
      async () => ({ outcome: 'unreadable', reason: 'no' }) as const,
      async () => await Promise.reject(new Error('refused')),
    ]) {
      const { service, kept } = world({ hostFacts, folder: { seen: seenFor(A, passive(96)), record: passive(96) } });
      should((await service.view(subject('claude'))).usage).eql(unknown);
      // Nothing was looked at, written or removed: the number is there when the file can be read again.
      should(kept?.kept.record).eql(passive(96));
      should(kept?.calls).eql([]);
    }
  });

  it('(5) should keep the number across a restart: a new service over the same folder shows it again', async () => {
    const first = world({
      hostFacts: async () => terminal(A),
      folder: { seen: seenFor(A, passive(64)), record: passive(64) },
    });
    should((await first.service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(64);

    const second = world({
      hostFacts: async () => terminal(A),
      folder: { seen: first.kept?.kept.seen as SeenSignIn, record: first.kept?.kept.record as PassiveUsageRecord },
    });
    should((await second.service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(64);
  });

  it('should take the newer of the status line number and the last Check now, and read a Check now only for the sign-in it was made under', async () => {
    let signIn = A;
    const { service } = world({
      hostFacts: async () => terminal(signIn),
      hostUsage: async () => ({
        source: 'anthropic-usage',
        at: NOW - 1_000,
        fiveHour: { usedPercent: 70, resetAt: NOW + HOUR },
      }),
      folder: { seen: seenFor(A, passive(64, { at: NOW - 600_000 })), record: passive(64, { at: NOW - 600_000 }) },
    });

    const checked = await service.readHostUsage(subject('claude'), 'person');
    should(checked.usage.fiveHour.usedPercent).equal(70);
    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(70);

    // (f) the terminal signs in to another account: the Check now of the first one is gone, not shown for this one
    signIn = B;
    should((await service.view(subject('claude'))).usage).eql(unknown);
  });

  it('should keep no sign-in for a Check now when the terminal signed in to another account while it was made', async () => {
    let signIn = A;
    const { service, kept } = world({
      hostFacts: async () => terminal(signIn),
      hostUsage: async () => {
        signIn = B;
        return { source: 'anthropic-usage', at: NOW, fiveHour: { usedPercent: 70, resetAt: NOW + HOUR } };
      },
      folder: { seen: seenFor(A, passive(64)), record: passive(64) },
    });

    await service.readHostUsage(subject('claude'), 'person');

    // no digest kept for it, no proof given to the folder, and it shows for neither sign-in
    should(kept?.calls.some(call => call.endsWith(':proof'))).be.false();
    should((await service.view(subject('claude'))).usage).eql(unknown);
    signIn = A;
    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).not.equal(70);
  });

  it('(f) should let a real Check now that finds a LOWER number of the same window take the status line number\u2019s place', async () => {
    const { service, kept } = world({
      hostFacts: async () => terminal(A),
      hostUsage: async () => ({
        source: 'anthropic-usage',
        at: NOW,
        fiveHour: { usedPercent: 40, resetAt: NOW + HOUR },
      }),
      folder: { seen: seenFor(A, passive(96, { at: NOW - 600_000 })), record: passive(96, { at: NOW - 600_000 }) },
    });

    await service.readHostUsage(subject('claude'), 'person');

    should(kept?.kept.record?.fiveHour?.usedPercent).equal(40);
    should(kept?.calls).containEql('rebase');
  });

  it('should show no number, and not throw, when the folder cannot be looked at', async () => {
    const { service } = world({
      hostFacts: async () => terminal(A),
      folder: { seen: seenFor(A, passive(64)), record: passive(64) },
      ports: {
        hostPassiveUsage: async () => {
          throw new Error('the folder is gone');
        },
      },
    });

    should((await service.view(subject('claude'))).usage).eql(unknown);
  });

  it('should still answer a Check now when the status line number cannot be lowered', async () => {
    const { service } = world({
      hostFacts: async () => terminal(A),
      hostUsage: async () => ({
        source: 'anthropic-usage',
        at: NOW,
        fiveHour: { usedPercent: 40, resetAt: NOW + HOUR },
      }),
      folder: { seen: seenFor(A, passive(96, { at: NOW - 600_000 })), record: passive(96, { at: NOW - 600_000 }) },
      ports: {
        rebasePassiveUsage: async () => {
          throw new Error('the file cannot be written');
        },
      },
    });

    should((await service.readHostUsage(subject('claude'), 'person')).usage.fiveHour.usedPercent).equal(40);
  });

  it('(6) should read no token and make no call: the digest and the folder\u2019s numbers only', async () => {
    const { service } = world({
      hostFacts: async () => terminal(A),
      folder: { seen: seenFor(A, passive(64)), record: passive(64) },
    });
    // activeUsage and the owned store both throw above: any read of a token or any call would fail these views.

    should((await service.view(subject('claude'))).usage.fiveHour.usedPercent).equal(64);
    should((await service.observe(subject('claude'))).usage.fiveHour.usedPercent).equal(64);
  });

  it('(7) should leave a Codex sign-in of the terminal as it is: no status line number is read for it', async () => {
    const { service, kept } = world({
      hostFacts: async () => terminal(A),
      folder: { seen: seenFor(A, passive(96)), record: passive(96) },
    });

    should((await service.view(subject('codex'))).usage).eql(unknown);
    should(kept?.calls).eql([]);
  });

  it('should do nothing where nothing reads it (no folder port wired)', async () => {
    const { service } = world({ hostFacts: async () => terminal(A) });

    should((await service.view(subject('claude'))).usage).eql(unknown);
  });
});

describe('the digest of the terminal\u2019s sign-in', () => {
  const file = (refreshToken: unknown) => JSON.stringify({ claudeAiOauth: { accessToken: 'fake-a', refreshToken } });

  it('should be thirty-two hex characters that contain no part of a token, the same for the same sign-in', () => {
    const digest = signInDigestOf(file('fake-refresh-one'));

    should(digest).match(/^[0-9a-f]{32}$/u);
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

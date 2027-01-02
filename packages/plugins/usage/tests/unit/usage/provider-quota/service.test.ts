import { describe, it } from 'bun:test';
import { SteadyUsageReads } from '../../../../daemon/lib/jobs/steady-reads.ts';
import { ProviderQuotaReadingSchema } from '../../../../contract/index.ts';
import { instantFromEpochMs } from '@ferretry/std';
import should from 'should';
import type { ProviderQuotaLogin } from '../../../../daemon/lib/usage/provider-quota/plan.ts';
import {
  monthStartMs,
  PROVIDER_QUOTA_KEY_CHANGED_MS,
  PROVIDER_QUOTA_MIN_INTERVAL_MS,
  PROVIDER_QUOTA_NOTES,
  ProviderQuotaService,
  type TranscriptSpend,
  type TranscriptSpendPort,
} from '../../../../daemon/lib/usage/provider-quota/service.ts';
import type { AuthorizedOutcome, CredentialPlacement, OutboundHttpRequest } from '@ferretry/core-vault/contract';
import type { OutboundAuthorizerPort } from '../../../../daemon/lib/usage/provider-quota/service.ts';
import { DEEPSEEK_BALANCE, MINIMAX_LOGIN_FAIL, NOW_MS, ZAI_QUOTA } from './fixtures.ts';
import { login as makeLogin, preset } from './logins.ts';

const NOW = instantFromEpochMs(NOW_MS);

const login = (id: string, presetId: string | undefined, env: Record<string, string>): ProviderQuotaLogin =>
  makeLogin(id, { harness: 'claude', env }, presetId === undefined ? undefined : preset(presetId));

const GLM = login('glm', 'zai-glm', {
  ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
  ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}',
});
const DEEPSEEK = login('ds', 'deepseek', {
  ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
  ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}',
});
const ANTHROPIC = login('api', 'anthropic-api-key', { ANTHROPIC_API_KEY: '${secret:ANTHROPIC_API_KEY}' });

interface SentCall {
  readonly loginId: string;
  readonly variable: string;
  readonly hosts: readonly string[];
  readonly request: OutboundHttpRequest;
  readonly placement: CredentialPlacement | undefined;
}

/** The outbound holder, faked: answers from a script per URL and remembers each call. Never the network. */
class ScriptedAuthorizer implements Pick<OutboundAuthorizerPort, 'send'> {
  readonly calls: SentCall[] = [];
  release: (() => void) | undefined;
  constructor(
    public answer: (url: string) => AuthorizedOutcome | Promise<AuthorizedOutcome> = () => ({
      kind: 'completion',
      payload: ZAI_QUOTA,
    }),
  ) {}
  async send(
    loginId: string,
    variable: string,
    hosts: readonly string[],
    request: OutboundHttpRequest,
    placement?: CredentialPlacement,
  ): Promise<AuthorizedOutcome> {
    this.calls.push({ loginId, variable, hosts, request, placement });
    return await this.answer(request.url);
  }
}

class FixedSpend implements TranscriptSpendPort {
  readonly asked: [readonly string[], number][] = [];
  constructor(private readonly answer: TranscriptSpend | undefined) {}
  async spend(agents: readonly string[], sinceMs: number): Promise<TranscriptSpend | undefined> {
    this.asked.push([agents, sinceMs]);
    return this.answer;
  }
}

const harness = (
  logins: readonly ProviderQuotaLogin[],
  authorizer = new ScriptedAuthorizer(),
  spend?: TranscriptSpendPort,
) => {
  const clock = { now: NOW_MS };
  const service = new ProviderQuotaService({
    logins: async () => logins,
    authorizer,
    ...(spend === undefined ? {} : { spend }),
    clock: { nowMs: () => clock.now },
  });
  return { service, authorizer, clock };
};

describe('ProviderQuotaService — when it reads', () => {
  it('should share an in-flight provider read with a watcher and report the outcome', async () => {
    let release = () => {};
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const authorizer = new ScriptedAuthorizer(async () => {
      await pending;
      return { kind: 'completion', payload: ZAI_QUOTA };
    });
    const { service } = harness([GLM], authorizer);
    const watcher = service.watch();
    const steady = service.readLogin('glm');
    await Promise.resolve();
    await Promise.resolve();
    for (let step = 0; step < 10; step++) await Promise.resolve();
    should(authorizer.calls).have.length(1);
    release();
    await watcher;
    should(await steady).equal(true);
    should(await service.readLogin('missing')).equal(false);
  });

  it('should report failed reads even when retaining the last provider measurement', async () => {
    const { service, authorizer, clock } = harness([GLM]);
    should(await service.readLogin('glm')).equal(true);
    const reading = service.peek('glm');
    clock.now += 15_000;
    authorizer.answer = () => ({ kind: 'unreachable' });
    should(await service.readLogin('glm')).equal(false);
    should(service.peek('glm')).equal(reading);
  });

  it('should ask the provider of no login that is switched off, by a look or by the steady round, and keep its last number', async () => {
    // Arrange: both are read once, then one is switched off.
    const rows = [GLM, DEEPSEEK];
    const answers = new ScriptedAuthorizer(url => ({
      kind: 'completion',
      payload: url.includes('deepseek') ? DEEPSEEK_BALANCE : ZAI_QUOTA,
    }));
    const { service, authorizer, clock } = harness(rows, answers);
    await service.watch();
    const last = service.peek('glm');
    rows[0] = { ...GLM, disabled: true };
    authorizer.calls.length = 0;

    // Act
    clock.now += PROVIDER_QUOTA_MIN_INTERVAL_MS;
    await service.watch();
    clock.now += PROVIDER_QUOTA_MIN_INTERVAL_MS;
    const steady = await service.readLogin('glm');

    // Assert
    should(authorizer.calls.map(call => call.loginId)).deepEqual(['ds']);
    should(steady).equal(true);
    should(service.peek('glm')).equal(last);

    // Switched on again, the next look asks it.
    rows[0] = GLM;
    await service.watch();
    should(authorizer.calls.map(call => call.loginId)).containEql('glm');
  });

  it('should call a login that is switched off and was never read no failure, so the steady round does not wait longer once it is on', async () => {
    const { service, authorizer } = harness([{ ...GLM, disabled: true }]);

    const steady = await service.readLogin('glm');

    should(steady).equal(true);
    should(authorizer.calls).be.empty();
  });

  it('should refresh only the named steady-read login within its 15-second cadence tolerance', async () => {
    const { service, authorizer, clock } = harness([GLM, DEEPSEEK]);
    await service.readLogin('glm');
    clock.now += 13_999;
    await service.readLogin('glm');
    should(authorizer.calls.map(call => call.loginId)).deepEqual(['glm']);
    clock.now += 1_001;
    await service.readLogin('glm');
    await service.readLogin('missing');
    should(authorizer.calls.map(call => call.loginId)).deepEqual(['glm', 'glm']);
  });

  it('should read nothing until somebody watches, then read the provider once through the outbound holder', async () => {
    // Arrange
    const { service, authorizer } = harness([GLM]);

    // Act
    const before = service.peek('glm');
    await service.watch();

    // Assert
    should(before).be.undefined();
    should(authorizer.calls.map(call => [call.loginId, call.variable, call.hosts, call.request.url])).deepEqual([
      ['glm', 'ANTHROPIC_AUTH_TOKEN', ['api.z.ai'], 'https://api.z.ai/api/monitor/usage/quota/limit'],
    ]);
    const reading = ProviderQuotaReadingSchema.parse(service.peek('glm'));
    should(reading).containDeep({
      source: 'zai-coding-plan',
      via: 'endpoint',
      exhausted: false,
      unverified: true,
      at: NOW,
    });
    should(reading.windows.map(window => window.label)).deepEqual(['5h', 'week', 'tools']);
    should(service.peekAgent('glm-agent')).equal(service.peek('glm'));
    should(service.peekAgent('unknown')).be.undefined();
  });

  it('should read one login at most once a minute however many watch, and share a read in flight', async () => {
    // Arrange
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const authorizer = new ScriptedAuthorizer(async () => {
      await gate;
      return { kind: 'completion', payload: ZAI_QUOTA };
    });
    const { service, clock } = harness([GLM], authorizer);

    // Act
    const first = service.watch();
    const second = service.watch();
    await Promise.resolve();
    release();
    await Promise.all([first, second]);
    clock.now += PROVIDER_QUOTA_MIN_INTERVAL_MS - 1;
    await service.watch();
    const withinAMinute = authorizer.calls.length;
    clock.now += 1;
    await service.watch();

    // Assert
    should(withinAMinute).equal(1);
    should(authorizer.calls).have.length(2);
  });

  it('should never reject a watch when the logins cannot be listed', async () => {
    // Arrange
    const service = new ProviderQuotaService({
      logins: async () => {
        throw new Error('config unreadable');
      },
      authorizer: new ScriptedAuthorizer(),
      clock: { nowMs: () => NOW_MS },
    });

    // Act & Assert
    await service.watch();
    should(service.peek('glm')).be.undefined();
  });
});

describe('ProviderQuotaService — a read nobody asked for', () => {
  const asked = (authorizer: ScriptedAuthorizer): readonly string[] => authorizer.calls.map(call => call.loginId);

  it('should read a login that was just added, and no other', async () => {
    const { service, authorizer } = harness([GLM, DEEPSEEK]);
    await service.readAdded('glm');
    should(asked(authorizer)).eql(['glm']);
    should(service.peek('glm')?.via).equal('endpoint');
    should(service.peek('ds')).be.undefined();
  });

  it('should not read a login that is added switched off', async () => {
    const { service, authorizer } = harness([{ ...GLM, disabled: true }]);
    await service.readAdded('glm');
    should(asked(authorizer)).be.empty();
  });

  it('should ask again at a changed secret only the login whose key was refused', async () => {
    let refuses = true;
    const { service, authorizer } = harness(
      [GLM, DEEPSEEK],
      new ScriptedAuthorizer(url =>
        refuses && url.includes('z.ai') ? { kind: 'status', status: 401 } : { kind: 'completion', payload: ZAI_QUOTA },
      ),
    );
    await service.watch();
    refuses = false;
    authorizer.calls.length = 0;
    await service.readNewKeys();
    should(asked(authorizer)).eql(['glm']);
    should(service.peek('glm')?.via).equal('endpoint');
  });

  it('should never reject when the logins cannot be listed', async () => {
    const service = new ProviderQuotaService({
      logins: async () => {
        throw new Error('config unreadable');
      },
      authorizer: new ScriptedAuthorizer(),
      clock: { nowMs: () => NOW_MS },
    });
    await service.readAdded('glm');
    await service.readNewKeys();
    should(service.peek('glm')).be.undefined();
  });
});

describe('ProviderQuotaService — in which order', () => {
  it('should stamp a balance reading as verified when its provider documents the endpoint', async () => {
    // Arrange
    const { service } = harness(
      [DEEPSEEK],
      new ScriptedAuthorizer(() => ({ kind: 'completion', payload: DEEPSEEK_BALANCE })),
    );

    // Act
    await service.watch();

    // Assert
    should(service.peek('ds')).deepEqual({
      source: 'deepseek-balance',
      via: 'endpoint',
      windows: [],
      balance: { amount: 12.5, currency: 'USD' },
      exhausted: false,
      unverified: false,
      at: NOW,
    });
  });

  it('should fall back to transcript cost this month when the provider refuses the key, and say why', async () => {
    // Arrange
    const spend = new FixedSpend({ usdMicros: 3_250_000, sessions: 3, unpriced: 1 });
    const minimax = login('glm', 'minimax', {
      ANTHROPIC_BASE_URL: 'https://api.minimax.io/anthropic',
      ANTHROPIC_API_KEY: '${secret:MINIMAX_API_KEY}',
    });
    const cases: [ProviderQuotaLogin, AuthorizedOutcome][] = [
      [GLM, { kind: 'status', status: 401 }],
      [minimax, { kind: 'completion', payload: MINIMAX_LOGIN_FAIL }],
      [GLM, { kind: 'secret_missing' }],
    ];
    for (const [subject, outcome] of cases) {
      const { service } = harness([subject], new ScriptedAuthorizer(() => outcome), spend);

      // Act
      await service.watch();

      // Assert
      const reading = service.peek('glm');
      should(reading).containDeep({
        via: 'transcript',
        spend: { amountUsd: 3.25, since: new Date(monthStartMs(NOW_MS)).toISOString(), sessions: 3, unpriced: 1 },
        windows: [],
      });
      should([PROVIDER_QUOTA_NOTES.rejected, PROVIDER_QUOTA_NOTES.missing]).containEql(reading?.note);
    }
    should(spend.asked[0]).deepEqual([['glm'], Date.parse('2026-10-01T00:00:00.000Z')]);
  });

  it('should say a quota is read from an undocumented source only when it was read from an endpoint', async () => {
    // Arrange (GLM's preset is marked unverified)
    const read = harness([GLM], new ScriptedAuthorizer(() => ({ kind: 'completion', payload: ZAI_QUOTA })));
    const counted = harness(
      [GLM],
      new ScriptedAuthorizer(() => ({ kind: 'status', status: 401 })),
      new FixedSpend({ usdMicros: 3_250_000, sessions: 3, unpriced: 0 }),
    );
    const nothing = harness([GLM], new ScriptedAuthorizer(() => ({ kind: 'unreachable' })), new FixedSpend(undefined));

    // Act
    await Promise.all([read, counted, nothing].map(async entry => await entry.service.watch()));

    // Assert
    should(read.service.peek('glm')).containDeep({ via: 'endpoint', unverified: true });
    should(counted.service.peek('glm')).containDeep({ via: 'transcript', unverified: false });
    should(nothing.service.peek('glm')).containDeep({ via: 'unknown', unverified: false });
  });

  it('should keep the last endpoint reading through a blip, and fall back when there never was one', async () => {
    // Arrange
    let outcome: AuthorizedOutcome = { kind: 'completion', payload: ZAI_QUOTA };
    const { service, clock } = harness([GLM], new ScriptedAuthorizer(() => outcome));
    await service.watch();
    const good = service.peek('glm');
    const blips: AuthorizedOutcome[] = [
      { kind: 'timeout' },
      { kind: 'status', status: 503 },
      { kind: 'unreadable' },
      { kind: 'oversized' },
      { kind: 'completion', payload: { nope: true } },
    ];

    for (const blip of blips) {
      outcome = blip;
      clock.now += 3_600_000;

      // Act
      await service.watch();

      // Assert
      should(service.peek('glm')).equal(good);
    }
    const fresh = harness([GLM], new ScriptedAuthorizer(() => ({ kind: 'unreachable' })));
    await fresh.service.watch();
    should(fresh.service.peek('glm')).containDeep({ via: 'unknown', note: PROVIDER_QUOTA_NOTES.unanswered });
    const unreadable = harness([GLM], new ScriptedAuthorizer(() => ({ kind: 'oversized' })));
    await unreadable.service.watch();
    should(unreadable.service.peek('glm')).containDeep({ via: 'unknown', note: PROVIDER_QUOTA_NOTES.unreadable });
  });

  it('should replace an endpoint reading once the provider refuses the key (401), or does not let it read usage (403)', async () => {
    for (const [status, note] of [
      [401, PROVIDER_QUOTA_NOTES.rejected],
      [403, PROVIDER_QUOTA_NOTES.forbidden],
    ] as const) {
      // Arrange
      let outcome: AuthorizedOutcome = { kind: 'completion', payload: ZAI_QUOTA };
      const { service, clock } = harness([GLM], new ScriptedAuthorizer(() => outcome));
      await service.watch();
      should(service.peek('glm')?.via).equal('endpoint');
      outcome = { kind: 'status', status };
      clock.now += PROVIDER_QUOTA_MIN_INTERVAL_MS;

      // Act
      await service.watch();

      // Assert
      should(service.peek('glm')).containDeep({ via: 'unknown', note });
    }
  });

  it('should ask again at once when a secret changed after the provider refused the key or its usage', async () => {
    for (const [status, note] of [
      [401, PROVIDER_QUOTA_NOTES.rejected],
      [403, PROVIDER_QUOTA_NOTES.forbidden],
    ] as const) {
      // Arrange
      let outcome: AuthorizedOutcome = { kind: 'status', status };
      const { service } = harness([GLM], new ScriptedAuthorizer(() => outcome));
      await service.watch();
      outcome = { kind: 'completion', payload: ZAI_QUOTA };
      await service.watch();
      should(service.peek('glm')?.note).equal(note);

      // Act
      service.keysChanged();
      await service.watch();

      // Assert
      should(service.peek('glm')?.via).equal('endpoint');
    }
  });

  it('should not keep a refusal of the old key when the secret changed while it was asked', async () => {
    // Arrange
    let refuseOldKey = (): void => undefined;
    const oldKey = new Promise<AuthorizedOutcome>(resolve => {
      refuseOldKey = () => resolve({ kind: 'status', status: 401 });
    });
    let asked = 0;
    const { service } = harness(
      [GLM],
      new ScriptedAuthorizer(() => {
        asked += 1;
        return asked === 1 ? oldKey : { kind: 'completion', payload: ZAI_QUOTA };
      }),
    );
    const watching = service.watch();
    for (let step = 0; step < 50 && asked === 0; step++) await Promise.resolve();
    should(asked).equal(1);

    // Act
    service.keysChanged();
    refuseOldKey();
    await watching;

    // Assert
    should(asked).equal(2);
    should(service.peek('glm')?.via).equal('endpoint');
  });

  it('should take a change of one login for that login alone, also while it is asked', async () => {
    for (const [changed, times] of [
      ['glm', 2],
      ['ds', 1],
    ] as const) {
      // Arrange: the key of `glm` is refused, and the answer is out.
      let refuse = (): void => undefined;
      const refusal = new Promise<AuthorizedOutcome>(resolve => {
        refuse = () => resolve({ kind: 'status', status: 401 });
      });
      let first = true;
      const { service, authorizer } = harness(
        [GLM],
        new ScriptedAuthorizer(() => {
          if (!first) return { kind: 'status', status: 401 };
          first = false;
          return refusal;
        }),
      );
      const watching = service.watch();
      for (let step = 0; step < 50 && authorizer.calls.length === 0; step++) await Promise.resolve();

      // Act 1: the change comes while it is asked.
      service.keysChanged(changed);
      refuse();
      await watching;

      // Assert
      should(authorizer.calls).have.length(times);
      should(service.peek('glm')?.note).equal(PROVIDER_QUOTA_NOTES.rejected);

      // Act 2: a change of the other login, and a look.
      authorizer.calls.length = 0;
      service.keysChanged('ds');
      await service.watch();

      // Assert
      should(authorizer.calls).be.empty();
    }
  });

  it('should ask at most twice, then once in ten seconds, however often secrets change', async () => {
    // Arrange — every request meets another change, and the key stays bad.
    let asked = 0;
    let changed = (): void => undefined;
    const { service, clock } = harness(
      [GLM],
      new ScriptedAuthorizer(() => {
        asked += 1;
        changed();
        return { kind: 'status', status: 401 };
      }),
    );
    changed = () => service.keysChanged();

    // Act & Assert
    await service.watch();
    should(asked).equal(2);
    should(service.peek('glm')?.note).equal(PROVIDER_QUOTA_NOTES.changed);
    await service.watch();
    should(asked).equal(2);
    clock.now += PROVIDER_QUOTA_KEY_CHANGED_MS;
    await service.watch();
    should(asked).equal(3);
  });

  it('should not call a key refused once it changed, until the provider refuses the new one', async () => {
    // Arrange — the early ask is spent on a second bad key.
    let outcome: AuthorizedOutcome = { kind: 'status', status: 401 };
    let asked = 0;
    const { service, clock } = harness(
      [GLM],
      new ScriptedAuthorizer(() => {
        asked += 1;
        return outcome;
      }),
    );
    await service.watch();
    service.keysChanged();
    should(service.peek('glm')?.note).equal(PROVIDER_QUOTA_NOTES.changed);
    await service.watch();
    should(service.peek('glm')?.note).equal(PROVIDER_QUOTA_NOTES.rejected);

    // Act — a good key is stored inside the ten seconds, so nobody asks yet.
    service.keysChanged();
    outcome = { kind: 'completion', payload: ZAI_QUOTA };
    await service.watch();

    // Assert
    should(asked).equal(2);
    should(service.peek('glm')?.note).equal(PROVIDER_QUOTA_NOTES.changed);
    clock.now += PROVIDER_QUOTA_KEY_CHANGED_MS;
    await service.watch();
    should(service.peek('glm')?.via).equal('endpoint');
  });

  it('should not trust a refusal saved before a restart, and ask at the first look', async () => {
    // Arrange
    const { service: first, clock } = harness([GLM], new ScriptedAuthorizer(() => ({ kind: 'status', status: 401 })));
    await first.watch();
    const reading = ProviderQuotaReadingSchema.parse(first.peek('glm'));
    should(reading.note).equal(PROVIDER_QUOTA_NOTES.rejected);
    const authorizer = new ScriptedAuthorizer();
    const service = new ProviderQuotaService({
      logins: async () => [GLM],
      authorizer,
      clock: { nowMs: () => clock.now },
      saved: { read: async () => ({ readAt: instantFromEpochMs(clock.now), reading }), write: async () => undefined },
    });

    // Act
    await service.lastAttempt('glm');
    const restored = service.peek('glm')?.note;
    await service.watch();

    // Assert
    should(restored).equal(PROVIDER_QUOTA_NOTES.changed);
    should(authorizer.calls).have.length(1);
    should(service.peek('glm')?.via).equal('endpoint');
  });

  it('should not ask again early for a changed secret when nothing was refused', async () => {
    // Arrange
    let asked = 0;
    const { service } = harness(
      [GLM],
      new ScriptedAuthorizer(() => {
        asked += 1;
        return { kind: 'status', status: 503 };
      }),
    );
    await service.watch();

    // Act
    service.keysChanged();
    await service.watch();

    // Assert
    should(asked).equal(1);
  });

  it('should treat an authorizer that throws as a provider that did not answer', async () => {
    // Arrange
    const { service } = harness(
      [GLM],
      new ScriptedAuthorizer(() => {
        throw new Error('socket closed');
      }),
    );

    // Act
    await service.watch();

    // Assert
    should(service.peek('glm')).containDeep({ via: 'unknown', note: PROVIDER_QUOTA_NOTES.unanswered });
  });

  it('should count a provider with no endpoint from the transcripts, and say "unknown" when nothing was priced', async () => {
    // Arrange
    const priced = harness(
      [ANTHROPIC],
      new ScriptedAuthorizer(),
      new FixedSpend({ usdMicros: 0, sessions: 2, unpriced: 1 }),
    );
    const unpriced = harness(
      [ANTHROPIC],
      new ScriptedAuthorizer(),
      new FixedSpend({ usdMicros: 0, sessions: 2, unpriced: 2 }),
    );
    const nothing = harness([ANTHROPIC], new ScriptedAuthorizer(), new FixedSpend(undefined));
    const noPort = harness([ANTHROPIC]);

    // Act
    await Promise.all([priced, unpriced, nothing, noPort].map(async entry => await entry.service.watch()));

    // Assert
    should(priced.service.peek('api')).containDeep({ source: 'transcript-pricing', via: 'transcript' });
    should(priced.service.peek('api')).not.have.property('note');
    for (const entry of [unpriced, nothing, noPort]) {
      should(entry.service.peek('api')).containDeep({ via: 'unknown', note: PROVIDER_QUOTA_NOTES.nothingPriced });
    }
    should(priced.authorizer.calls).have.length(0);
  });

  it('should say a local model has no quota, and a login without a preset is counted from transcripts', async () => {
    // Arrange
    const ollama = makeLogin('local', { harness: 'codex', codexProvider: {} }, preset('ollama-codex'));
    const bare = login('bare', undefined, { ANTHROPIC_API_KEY: '${secret:K}' });
    const { service } = harness(
      [ollama, bare],
      new ScriptedAuthorizer(),
      new FixedSpend({ usdMicros: 1, sessions: 1, unpriced: 0 }),
    );

    // Act
    await service.watch();

    // Assert
    should(service.peek('local')).containDeep({ source: 'none', via: 'unknown', note: PROVIDER_QUOTA_NOTES.local });
    should(service.peek('bare')).containDeep({ source: 'transcript-pricing', via: 'transcript' });
  });

  it('should say why when no endpoint read can be planned, and a spend port that fails counts as none', async () => {
    // Arrange
    const templated = login('t', 'zai-glm', { ANTHROPIC_AUTH_TOKEN: 'Bearer ${secret:ZAI_API_KEY}' });
    const failing: TranscriptSpendPort = {
      spend: async () => {
        throw new Error('index closed');
      },
    };
    const { service, authorizer } = harness([templated], new ScriptedAuthorizer(), failing);

    // Act
    await service.watch();

    // Assert
    should(authorizer.calls).have.length(0);
    should(service.peek('t')?.note).startWith('This login’s key is not a single');
  });
});

describe('monthStartMs', () => {
  it('should be the first instant of the UTC month', () => {
    // Act & Assert
    should(new Date(monthStartMs(NOW_MS)).toISOString()).equal('2026-10-01T00:00:00.000Z');
  });
});

describe('provider quota shared deadlines', () => {
  it('lets a watched idle login refresh at 60 seconds but preserves failure backoff across callers', async () => {
    const { service, authorizer, clock } = harness([GLM]);
    await service.readLogin('glm', 3_600_000);
    clock.now += 60_000;
    await service.watch();
    should(authorizer.calls).have.length(2);
    authorizer.answer = () => ({ kind: 'unreachable' });
    for (const interval of [15_000, 30_000, 60_000]) {
      clock.now += interval;
      await service.readLogin('glm');
    }
    should(authorizer.calls).have.length(5);
    const measured = service.peek('glm');
    clock.now += 60_000;
    await service.watch();
    await service.readLogin('glm');
    should(authorizer.calls).have.length(5);
    should(service.peek('glm')).equal(measured);
    clock.now += 60_000;
    authorizer.answer = () => ({ kind: 'completion', payload: ZAI_QUOTA });
    await service.watch();
    should(authorizer.calls).have.length(6);
    clock.now += 15_000;
    await service.readLogin('glm');
    should(authorizer.calls).have.length(7);
  });

  it('treats future attempts as due after a backward wall-clock jump', async () => {
    const { service, authorizer, clock } = harness([GLM]);
    await service.watch();
    clock.now -= 1;
    await service.watch();
    should(authorizer.calls).have.length(2);
  });

  it('starts a restarted reader from saved readAt, keeping measurement time separate', async () => {
    const { service: first, clock, authorizer } = harness([GLM]);
    await first.watch();
    const reading = ProviderQuotaReadingSchema.parse(first.peek('glm'));
    const saved = { readAt: instantFromEpochMs(clock.now + 30_000), reading };
    const writes: unknown[] = [];
    const service = new ProviderQuotaService({
      logins: async () => [GLM],
      authorizer,
      clock: { nowMs: () => clock.now },
      saved: {
        read: async () => saved,
        write: async (_login, value) => {
          writes.push(value);
        },
      },
    });
    clock.now += 30_000;
    await Promise.all([service.lastAttempt('glm'), service.readLogin('glm')]);
    should(authorizer.calls).have.length(1);
    should(service.peek('glm')).equal(reading);
    clock.now += 13_999;
    await service.readLogin('glm');
    should(authorizer.calls).have.length(1);
    clock.now += 1_001;
    await service.readLogin('glm');
    should(authorizer.calls).have.length(2);
    should(writes).have.length(1);
  });

  it('still caches a reading when saved state is absent or storage fails', async () => {
    for (const fails of [false, true]) {
      const service = new ProviderQuotaService({
        logins: async () => [GLM],
        authorizer: new ScriptedAuthorizer(),
        clock: { nowMs: () => NOW_MS },
        saved: {
          read: async () => {
            if (fails) throw new Error('state unavailable');
            return undefined;
          },
          write: async () => {
            throw new Error('write unavailable');
          },
        },
      });
      should(await service.readLogin('glm')).equal(true);
      should(service.peek('glm')?.via).equal('endpoint');
    }
  });
});

describe('steady cadence through the shared provider floor', () => {
  it('keeps 15-second busy reads with 300-ms latency and 50-ms timer jitter for five minutes', async () => {
    const pending: { at: number; finish(): void }[] = [];
    const active = new Map<string, number>();
    let mostActive = 0;
    const authorizer = new ScriptedAuthorizer(
      url =>
        new Promise(resolve => {
          const count = (active.get(url) ?? 0) + 1;
          active.set(url, count);
          mostActive = Math.max(mostActive, count);
          pending.push({
            at: clock.now + 300,
            finish: () => {
              active.set(url, count - 1);
              resolve({ kind: 'completion', payload: url.includes('deepseek') ? DEEPSEEK_BALANCE : ZAI_QUOTA });
            },
          });
        }),
    );
    const { service, clock } = harness([GLM, DEEPSEEK], authorizer);
    const attempts = new Map<string, number>();
    const job = new SteadyUsageReads({
      clock: { nowMs: () => clock.now },
      history: {
        lastAttempt: login => attempts.get(login),
        recordAttempt: (login, at) => {
          attempts.set(login, at);
        },
        failures: () => 0,
        recordResult: () => {},
      },
      read: async (login, everyMs) => await service.readLogin(login, everyMs),
    });
    const settle = async () => {
      for (let step = 0; step < 40; step++) await Promise.resolve();
    };
    const advanceTo = async (at: number) => {
      for (;;) {
        const next = pending.findIndex(read => read.at <= at);
        if (next === -1) break;
        const [read] = pending.splice(next, 1);
        clock.now = read!.at;
        read!.finish();
        await settle();
      }
      clock.now = at;
    };
    const start = clock.now;
    for (let tick = 0; tick < 20; tick++) {
      await advanceTo(start + tick * 15_000 + (tick === 0 ? 0 : tick % 2 === 0 ? 50 : -50));
      await job.run([
        { login: 'glm', everyMs: 15_000 },
        { login: 'ds', everyMs: 3_600_000 },
      ]);
      await settle();
    }
    await advanceTo(start + 300_000);
    should(authorizer.calls.filter(call => call.loginId === 'glm').length).be.within(19, 21);
    should(authorizer.calls.filter(call => call.loginId === 'ds')).have.length(1);
    should(mostActive).equal(1);
    should(pending).have.length(0);
  });
});

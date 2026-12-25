import { describe, it } from 'bun:test';
import should from 'should';
import {
  agoWords,
  type FleetCredentialView,
  type FleetRuntimeView,
  type PackFleetFacts,
  quotaOf,
  runtimeRefusal,
} from '../../daemon/lib/foreign-pack.ts';

const NOW = '2026-10-30T12:00:00.000Z';

const credential = (overrides: Partial<FleetCredentialView> = {}): FleetCredentialView => ({
  id: 'login-a',
  status: { word: 'ready' },
  usage: { fiveHour: {}, weekly: {} },
  ...overrides,
});

const runtime = (overrides: Partial<FleetRuntimeView> = {}): FleetRuntimeView => ({
  name: 'Claude Atelier',
  wrapper: 'claude-auto-a',
  harness: 'claude',
  credential: { id: 'login-a', status: 'ready' },
  launch: { available: true },
  modelSet: { source: 'harness-default' },
  ...overrides,
});

const facts = (overrides: Partial<PackFleetFacts> = {}): PackFleetFacts => ({
  runtimes: [],
  credentials: [credential()],
  tools: [],
  unlaunchable: {},
  reportedZone: undefined,
  now: NOW,
  ...overrides,
});

describe('a login’s headroom', () => {
  it('should be unknown with no credential and when nothing was measured', () => {
    should(quotaOf(undefined, NOW)).match({ state: 'unknown', summary: 'unknown (never read)' });
    should(quotaOf(credential(), NOW)).match({ state: 'unknown', summary: 'unknown (never read)' });
    should(quotaOf(credential({ usage: { at: NOW, fiveHour: {}, weekly: {} } }), NOW)).match({
      state: 'unknown',
      summary: 'unknown (nothing measured)',
    });
  });

  describe('its age', () => {
    const reading = (ageMs: number, usedPercent = 10): FleetCredentialView =>
      credential({
        usage: { at: new Date(Date.parse(NOW) - ageMs).toISOString(), fiveHour: { usedPercent }, weekly: {} },
      });

    it('should use a fresh reading, up to and including its 30 s', () => {
      should(quotaOf(reading(0), NOW)).match({ state: 'plenty', leftPercent: 90 });
      should(quotaOf(reading(30_000), NOW)).match({ state: 'plenty', leftPercent: 90 });
    });

    it('should turn a claim of room that is 31 s old into unknown: no number, no windows, and never 0 % or 100 %', () => {
      const old = quotaOf(reading(31_000, 40), NOW);
      should(old).match({ state: 'unknown', windows: [], summary: 'unknown (last read 1 min ago)' });
      should(old.leftPercent).be.undefined();
      should(quotaOf(reading(31_000, 0), NOW).summary).not.match(/%/);
      should(quotaOf(reading(4 * 60_000), NOW).summary).equal('unknown (last read 4 min ago)');
    });

    it('should keep, on an old reading, the most the login can have left: it is a ceiling, never room', () => {
      should(quotaOf(reading(31_000, 40), NOW).atMostLeftPercent).equal(60);
      should(quotaOf(reading(31_000, 90), NOW).atMostLeftPercent).equal(10);
      should(quotaOf(reading(0, 90), NOW).atMostLeftPercent).be.undefined();
    });

    it('should keep a window the old reading had full, with its reset still ahead, EXHAUSTED and say how old it is', () => {
      const full = (ageMs: number, resetsAt?: string) =>
        credential({
          usage: {
            at: new Date(Date.parse(NOW) - ageMs).toISOString(),
            fiveHour: { usedPercent: 100, ...(resetsAt === undefined ? {} : { resetsAt }) },
            weekly: {},
          },
        });
      should(quotaOf(full(4 * 60_000, '2026-10-30T18:00:00.000Z'), NOW)).match({
        state: 'exhausted',
        leftPercent: 0,
        summary: 'out of quota until 18:00Z (last read 4 min ago)',
      });
      should(quotaOf(full(31_000), NOW)).match({ state: 'exhausted', summary: 'out of quota (last read 1 min ago)' });
      // A fresh one says no age.
      should(quotaOf(full(0, '2026-10-30T18:00:00.000Z'), NOW).summary).equal('out of quota until 18:00Z');
      // The reset has passed since: that window is back, and the old reading proves nothing about room.
      should(quotaOf(full(4 * 60_000, '2026-10-30T11:58:00.000Z'), NOW)).match({
        state: 'unknown',
        atMostLeftPercent: 100,
      });
    });

    it('should keep a provider that said "no more work" exhausted until a window has reset since', () => {
      const provider = (windows: { label: 'month'; usedPercent: number; resetsAt?: string }[]) =>
        credential({
          usage: {
            fiveHour: {},
            weekly: {},
            provider: { at: '2026-10-30T11:55:00.000Z', exhausted: true, windows },
          },
        });
      should(quotaOf(provider([]), NOW)).match({ state: 'exhausted', summary: 'out of quota (last read 5 min ago)' });
      should(quotaOf(provider([{ label: 'month', usedPercent: 70 }]), NOW).state).equal('exhausted');
      should(
        quotaOf(provider([{ label: 'month', usedPercent: 70, resetsAt: '2026-10-30T11:56:00.000Z' }]), NOW).state,
      ).equal('unknown');
    });

    it('should treat a reading stamped more than 5 s ahead of now as unknown (read in the future), and 5 s as fresh', () => {
      const ahead = (ms: number, usedPercent = 10) =>
        credential({
          usage: { at: new Date(Date.parse(NOW) + ms).toISOString(), fiveHour: { usedPercent }, weekly: {} },
        });
      should(quotaOf(ahead(5_000), NOW)).match({ state: 'plenty', leftPercent: 90 });
      should(quotaOf(ahead(5_001), NOW)).match({
        state: 'unknown',
        windows: [],
        atMostLeftPercent: 90,
        summary: 'unknown (read in the future)',
      });
      // A future stamp is no proof of room, but an exhausted one stays exhausted.
      should(quotaOf(ahead(60_000, 100), NOW)).match({
        state: 'exhausted',
        summary: 'out of quota (read in the future)',
      });
    });

    it('should keep when it was read, so a surface can say how old the unknown is', () => {
      should(quotaOf(reading(600_000), NOW).measuredAt).equal('2026-10-30T11:50:00.000Z');
    });

    it('should read the provider’s own stamp when the login has none', () => {
      const provider = (at: string) =>
        credential({
          usage: { fiveHour: {}, weekly: {}, provider: { at, windows: [{ label: 'month', usedPercent: 30 }] } },
        });
      should(quotaOf(provider(NOW), NOW).state).equal('plenty');
      should(quotaOf(provider('2026-10-30T11:00:00.000Z'), NOW).summary).equal('unknown (last read 60 min ago)');
    });

    it('should be unknown when the stamp is no instant, or when there is no now to age it against', () => {
      should(quotaOf(credential({ usage: { at: 'yesterday', fiveHour: { usedPercent: 5 }, weekly: {} } }), NOW)).match({
        state: 'unknown',
        summary: 'unknown (never read)',
      });
      should(quotaOf(reading(0), undefined)).match({ state: 'unknown', summary: 'unknown (never read)' });
    });

    it('should follow the setting: a tighter age turns a 10 s reading unknown, a looser one keeps a 5 min one', () => {
      should(quotaOf(reading(10_000), NOW, undefined, 5_000).state).equal('unknown');
      should(quotaOf(reading(300_000), NOW, undefined, 600_000).state).equal('plenty');
    });

    it('should still be exhausted by what a pane proved, however old the reading', () => {
      should(quotaOf(reading(900_000), NOW, { notice: 'n', spend: false }).state).equal('exhausted');
    });

    it('should say the age in minutes, hours and days', () => {
      should([10_000, 90_000, 119 * 60_000, 3 * 3_600_000, 47 * 3_600_000, 72 * 3_600_000].map(agoWords)).eql([
        '1 min ago',
        '2 min ago',
        '119 min ago',
        '3 h ago',
        '47 h ago',
        '3 d ago',
      ]);
    });
  });

  it('should band the tightest window: plenty, some, low and exhausted', () => {
    const at = (used: number) =>
      quotaOf(credential({ usage: { at: NOW, fiveHour: { usedPercent: used }, weekly: {} } }), NOW);
    should(at(10)).match({ state: 'plenty', leftPercent: 90, tightest: '5h', summary: '5h 10%' });
    should(at(60)).match({ state: 'some' });
    should(at(90)).match({ state: 'low' });
    should(at(100)).match({ state: 'exhausted', summary: 'out of quota' });
  });

  it('should say when an exhausted window resets, on the same day and on another', () => {
    const usage = (resetsAt: string) => ({ at: NOW, fiveHour: { usedPercent: 100, resetsAt }, weekly: {} });
    should(quotaOf(credential({ usage: usage('2026-10-30T18:00:00.000Z') }), NOW)?.summary).equal(
      'out of quota until 18:00Z',
    );
    should(quotaOf(credential({ usage: usage('2026-11-02T07:30:00.000Z') }), NOW)?.summary).equal(
      'out of quota until Nov 2 07:30Z',
    );
    should(quotaOf(credential({ usage: usage('later') }), NOW)?.summary).equal('out of quota until later');
  });

  it('should count a window whose reset has passed as fresh, and read the provider’s own windows', () => {
    const fresh = quotaOf(
      credential({
        usage: {
          at: '2026-10-30T11:59:50.000Z',
          fiveHour: { usedPercent: 100, resetsAt: '2026-10-30T11:30:00.000Z' },
          weekly: { usedPercent: 40 },
          provider: {
            windows: [
              { label: 'month', usedPercent: 30 },
              { label: 'week', usedPercent: 5 },
            ],
          },
        },
      }),
      NOW,
    );
    should(fresh.windows.map(window => window.label)).eql(['5h', 'week', 'month']);
    should(fresh.windows[0]).match({ reset: true, leftPercent: 100 });
    should(fresh.measuredAt).equal('2026-10-30T11:59:50.000Z');
    should(fresh.state).equal('plenty');
  });

  it('should be exhausted when the provider says no more work, until a window has reset', () => {
    const exhausted = credential({
      usage: { fiveHour: {}, weekly: {}, provider: { exhausted: true, at: NOW, windows: [] } },
    });
    should(quotaOf(exhausted, NOW)).match({ state: 'exhausted', measuredAt: NOW });
  });

  it('should be exhausted when a pane proved a spend or usage limit, until it lifts', () => {
    const held = quotaOf(credential(), NOW, {
      notice: 'monthly spend limit',
      spend: true,
      retryAt: Date.parse('2026-11-01T00:00:00.000Z'),
    });
    should(held).match({ state: 'exhausted', summary: 'hit its spend limit until Nov 1 00:00Z' });
    should(quotaOf(credential(), NOW, { notice: 'n', spend: false })).match({
      state: 'exhausted',
      summary: 'hit its usage limit',
    });
    should(quotaOf(credential(), undefined, { notice: 'n', spend: false, retryAt: 1 }).state).equal('exhausted');
    should(quotaOf(credential(), NOW, { notice: 'n', spend: false, retryAt: Date.parse(NOW) - 1 }).state).equal(
      'unknown',
    );
  });
});

describe('why a runtime cannot start a ferret', () => {
  const refusal = (r: FleetRuntimeView, model: string | undefined, f: PackFleetFacts) => runtimeRefusal(r, model, f);

  it('should not refuse a start on a quota nobody read: a login Logins did not list has none to be out of', () => {
    should(refusal(runtime(), undefined, facts({ credentials: [] }))).be.undefined();
  });

  it('should still refuse a start as out of quota on an OLD reading of a full window: an old reading cannot give room back', () => {
    const old = credential({
      usage: {
        at: '2026-10-30T11:00:00.000Z',
        fiveHour: { usedPercent: 100, resetsAt: '2026-10-30T18:00:00.000Z' },
        weekly: {},
      },
    });
    should(refusal(runtime(), undefined, facts({ credentials: [old] }))).match({
      code: 'out_of_quota',
      message: /out of quota until 18:00Z \(last read 60 min ago\)/,
    });
    should(refusal(runtime(), undefined, facts({ credentials: [old], staleAfterMs: 2 * 3_600_000 }))?.code).equal(
      'out_of_quota',
    );
  });

  it('should not refuse a start on an old reading that only claimed room', () => {
    const old = credential({
      usage: { at: '2026-10-30T11:00:00.000Z', fiveHour: { usedPercent: 10 }, weekly: {} },
    });
    should(refusal(runtime(), undefined, facts({ credentials: [old] }))).be.undefined();
  });

  it('should accept a runtime that is ready', () => {
    should(refusal(runtime(), undefined, facts())).be.undefined();
  });

  it('should refuse a runtime whose CLI is not installed', () => {
    const missing = facts({ tools: [{ harness: 'claude', label: 'Claude Code', installed: false }] });
    should(refusal(runtime(), undefined, missing)).match({
      code: 'cli_missing',
      message: /Claude Code is not installed/u,
    });
  });

  it('should refuse a login over its budget, naming the worse period and when it is back', () => {
    const over = (budget: FleetCredentialView['budget']) => facts({ credentials: [credential({ budget })] });
    const soft = refusal(
      runtime(),
      undefined,
      over({
        level: 'over_trigger',
        timeZone: 'America/Los_Angeles',
        daily: { level: 'over_trigger', trigger: 40, spentUsd: 41.2, resetsAt: '2026-10-31T07:00:00.000Z' },
        weekly: { level: 'ok', spentUsd: 1, resetsAt: 'x' },
      }),
    );
    should(soft).match({
      code: 'over_budget',
      message: /spent \$41\.20 of its \$40\.00 daily trigger on this machine; back at Sat 12:00 AM PDT$/u,
    });
    const hard = refusal(
      runtime(),
      undefined,
      over({
        level: 'over_hard',
        weekly: { level: 'over_hard', hard: 100, spentUsd: 120, resetsAt: '2026-11-03T00:00:00.000Z' },
        daily: { level: 'over_trigger', trigger: 10, spentUsd: 11, resetsAt: 'x' },
      }),
    );
    should(hard).match({
      code: 'over_budget',
      message: /\$120\.00 of its \$100\.00 weekly hard limit on this machine; back at Tue, Nov 3, 12:00 AM UTC$/u,
    });
    should(refusal(runtime(), undefined, over({ level: 'ok' }))).be.undefined();
    should(refusal(runtime(), undefined, over({ level: 'over_trigger' }))).be.undefined();
  });

  it('should say when a login is back in the owner’s reported zone, else the budget’s, else UTC (named)', () => {
    const budget = {
      level: 'over_trigger',
      daily: { level: 'over_trigger', trigger: 40, spentUsd: 41.2, resetsAt: '2026-10-31T07:00:00.000Z' },
    } as FleetCredentialView['budget'];
    const message = (patch: object, zone?: string) =>
      refusal(
        runtime(),
        undefined,
        facts({
          credentials: [credential({ budget: { ...budget, ...patch } as FleetCredentialView['budget'] })],
          ...(zone === undefined ? {} : { reportedZone: zone }),
        }),
      )?.message;
    should(message({ timeZone: 'America/Los_Angeles' }, 'Asia/Singapore')).endWith('back at Sat 3:00 PM GMT+8');
    should(message({ timeZone: 'America/Los_Angeles' })).endWith('back at Sat 12:00 AM PDT');
    should(message({})).endWith('back at Sat 7:00 AM UTC');
    should(message({}, 'America/Los_Angeles')).endWith('back at Sat 12:00 AM PDT');
  });

  it('should say a floor as one when some use is not counted or some requests have no price', () => {
    const over = (patch: object) =>
      facts({
        credentials: [
          credential({
            budget: {
              level: 'over_trigger',
              daily: { level: 'over_trigger', trigger: 40, spentUsd: 41.2, resetsAt: '2026-10-31T07:00:00.000Z' },
              ...patch,
            } as FleetCredentialView['budget'],
          }),
        ],
      });
    should(refusal(runtime(), undefined, over({ partial: true }))).match({
      message: /spent at least \$41\.20 of its \$40\.00 daily trigger/u,
    });
    should(refusal(runtime(), undefined, over({ unpriced: 3 }))).match({ message: /spent at least \$41\.20/u });
  });

  it('should refuse a runtime its launcher cannot start, and one that is disabled', () => {
    should(refusal(runtime(), undefined, facts({ unlaunchable: { 'claude-auto-a': 'no launcher' } }))).match({
      code: 'cli_missing',
      message: /cannot be launched: no launcher/u,
    });
    should(refusal(runtime({ disabled: { by: 'owner' } }), undefined, facts())).match({
      code: 'disabled',
      message: /it is disabled/u,
    });
    should(
      refusal(runtime({ disabled: {}, launch: { available: false, reason: 'paused' } }), undefined, facts()),
    ).match({ code: 'disabled', message: /paused/u });
  });

  it('should refuse a login that lacks secrets or needs signing in', () => {
    const lacking = facts({ credentials: [credential({ environment: { missingSecrets: ['KEY_A', 'KEY_B'] } })] });
    should(refusal(runtime(), undefined, lacking)).match({ code: 'not_logged_in', message: /KEY_A, KEY_B/u });
    const signedOut = facts({ credentials: [credential({ status: { word: 'needs_sign_in' } })] });
    should(refusal(runtime(), undefined, signedOut)).match({ code: 'not_logged_in', message: /needs signing in/u });
    const unknownLogin = facts({ credentials: [] });
    should(refusal(runtime({ credential: { id: 'login-a', status: 'needs_sign_in' } }), undefined, unknownLogin)).match(
      {
        code: 'not_logged_in',
      },
    );
  });

  it('should refuse a login out of quota, including by a limit a pane proved', () => {
    const spent = facts({
      credentials: [credential({ usage: { at: NOW, fiveHour: { usedPercent: 100 }, weekly: {} } })],
    });
    should(refusal(runtime(), undefined, spent)).match({ code: 'out_of_quota' });
    const paneLimits = new Map([['login-a', { notice: 'n', spend: true }]]);
    should(refusal(runtime(), undefined, facts({ paneLimits }))).match({ code: 'out_of_quota' });
  });

  it('should refuse a runtime that cannot launch for a reason of its own', () => {
    should(refusal(runtime({ launch: { available: false, reason: 'Sign in to launch' } }), undefined, facts())).match({
      code: 'not_logged_in',
      message: /Sign in to launch/u,
    });
  });

  it('should refuse a model the runtime does not offer, by its catalog or its model set', () => {
    const catalog = runtime({
      models: { choices: [{ id: 'opus', available: true }], catalog: { id: 'anthropic', customIds: false } },
    });
    should(refusal(catalog, 'opus', facts())).be.undefined();
    should(refusal(catalog, 'haiku', facts())).match({ code: 'model_unavailable' });
    const custom = runtime({ models: { choices: [], catalog: { id: 'zai', customIds: true } } });
    should(refusal(custom, 'anything', facts())).be.undefined();
    const set = runtime({
      modelSet: {
        source: 'model-set',
        models: [
          { id: 'opus', available: true },
          { id: 'haiku', available: false },
        ],
      },
    });
    should(refusal(set, 'opus', facts())).be.undefined();
    should(refusal(set, 'haiku', facts())).match({ code: 'model_unavailable' });
    should(refusal(runtime(), 'opus', facts())).match({ code: 'model_unavailable' });
    should(refusal(runtime({ modelSet: { source: 'model-set' } }), 'opus', facts())).match({
      code: 'model_unavailable',
    });
  });
});

describe('a limit with no time and a login that may have room again (the same rule as Packs)', () => {
  // The limit began at 11:59:00; NOW is 12:00:00. Claude names no reset time, so a ferret sitting at the limit after the
  // reset must not keep the login "exhausted" for ever: it gives way on a reading taken AFTER it began that shows room.
  const SINCE = Date.parse('2026-10-30T11:59:00.000Z');
  const open = { notice: 'You hit your limit', spend: false, since: SINCE };
  const after = '2026-10-30T11:59:40.000Z';
  const before = '2026-10-30T11:58:30.000Z';
  const reading = (at: string, fiveHour: number, weekly: number, resets: { five?: string; week?: string } = {}) =>
    credential({
      usage: {
        at,
        fiveHour: { usedPercent: fiveHour, resetsAt: resets.five ?? '2026-10-30T18:00:00.000Z' },
        weekly: { usedPercent: weekly, resetsAt: resets.week ?? '2026-11-02T00:00:00.000Z' },
      },
    });
  const held = (c: FleetCredentialView, limit: Parameters<typeof quotaOf>[2] = open, now: string | undefined = NOW) =>
    quotaOf(c, now, limit).state === 'exhausted';

  it('should hold on an older reading, and on a newer one at 100 %, 99 % or 91 %', () => {
    should(held(reading(before, 10, 20))).be.true();
    should(held(reading(after, 100, 30))).be.true();
    should(held(reading(after, 99, 20))).be.true();
    should(held(reading(after, 91, 20))).be.true();
  });

  it('should offer the login again on a newer reading with room, at 90 % used or less in EVERY window', () => {
    should(quotaOf(reading(after, 10, 20), NOW, open).state).equal('plenty');
    should(quotaOf(reading(after, 90, 90), NOW, open).state).equal('low');
    should(held(reading(after, 10, 99))).be.true();
  });

  it('should offer the login when its windows RESET since the limit began, and not for a reset before it or ahead', () => {
    const reset = reading(before, 100, 100, { five: '2026-10-30T11:59:10.000Z', week: '2026-10-30T11:59:20.000Z' });
    should(held(reset)).be.false();
    const early = reading(before, 100, 100, { five: '2026-10-30T11:50:00.000Z', week: '2026-10-30T11:50:00.000Z' });
    should(held(early)).be.true();
    should(held(reading(before, 100, 100))).be.true();
  });

  it('should hold after a restart (the older reading does not win), with no reading, with no clock and with no share', () => {
    const restarted = { ...open, since: Date.parse('2026-10-30T11:59:50.000Z') };
    should(held(reading(after, 10, 20), restarted)).be.true();
    should(held(credential())).be.true();
    should(quotaOf(reading(after, 10, 20), undefined, open).state).equal('exhausted');
    const noShare = credential({
      usage: { at: after, fiveHour: { usedPercent: 10 }, weekly: { resetsAt: '2026-11-02T00:00:00.000Z' } },
    });
    should(held(noShare)).be.true();
  });

  it('should hold a limit of unknown start, a spend limit and one with a time, whatever a newer reading says', () => {
    should(held(reading(after, 10, 20), { notice: 'n', spend: false })).be.true();
    should(held(reading(after, 10, 20), { ...open, spend: true })).be.true();
    should(held(reading(after, 10, 20), { ...open, retryAt: Date.parse(NOW) + 3_600_000 })).be.true();
  });

  it('should read the reading the provider took when the login has no stamp of its own', () => {
    const provider = credential({
      usage: {
        fiveHour: { usedPercent: 10 },
        weekly: { usedPercent: 20 },
        provider: { at: after, windows: [{ label: 'month', usedPercent: 5 }] },
      } as never,
    });
    should(held(provider)).be.false();
  });
});

/**
 * `registerHealth`: the job and the first pass it adds, and what the service it builds reads and tells through the
 * services it is handed (the catalog, the status read, Ferrets' roster and marks, the kernel's events), on fake ones.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import { LoginChanged } from '../../../contract/index.ts';
import type { LoginHealthState } from '../../../contract/index.ts';
import type { CredentialEntry } from '../../../daemon/lib/credentials/credentials-service.ts';
import { HEALTH_INTERVAL_MS } from '../../../daemon/lib/health/health.ts';
import { type HealthDeps, type LoginsDaemonContext, registerHealth } from '../../../daemon/lib/health/index.ts';

interface Job {
  readonly id: string;
  readonly schedule: { readonly every?: number; readonly onceAfterStart?: boolean; readonly delay?: number };
  readonly lane: string;
  readonly run: (signal: AbortSignal) => Promise<void>;
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 30));
const entry = (id: string, harness: string, store: string, extra: Record<string, unknown> = {}): CredentialEntry =>
  ({ id, resolution: { harness, store, ...extra } }) as unknown as CredentialEntry;

function setup(
  options: {
    ferrets?: boolean;
    saved?: LoginHealthState['logins'];
    roster?: readonly unknown[];
    platform?: string;
  } = {},
) {
  const clock = fixedClock('2026-12-08T20:00:00.000Z');
  const jobs: Job[] = [];
  const published: unknown[] = [];
  const marks: string[] = [];
  const renewed: string[] = [];
  let forgotten = 0;
  const roster =
    options.ferrets === false
      ? undefined
      : { list: async () => options.roster ?? [], rosterComplete: async () => true };
  const context = {
    kernel: {
      clock,
      events: { publish: (...args: unknown[]) => void published.push(args) },
      jobs: { add: (job: Job) => void jobs.push(job) },
      log: { warn: () => undefined },
      selfCounters: { platform: options.platform ?? 'linux' },
    },
    uses: {
      ferrets: {
        current: () =>
          roster === undefined
            ? undefined
            : {
                ...roster,
                markLoginEnded: async (id: string, signIn: number, reason: string) => {
                  marks.push(`ended:${id}:${String(signIn)}:${reason}`);
                },
                markLoginRestored: async (id: string, signIn: number) => {
                  marks.push(`restored:${id}:${String(signIn)}`);
                },
              },
      },
    },
  } as unknown as LoginsDaemonContext;
  const entries: CredentialEntry[] = [
    entry('ended', 'claude', 'ferretry'),
    entry('signedout', 'claude', 'ferretry'),
    entry('unreadable', 'claude', 'ferretry'),
    entry('codex', 'codex', 'ferretry'),
    entry('claudeDue', 'claude', 'ferretry'),
    entry('claudeNoToken', 'claude', 'ferretry'),
    entry('claudeRefused', 'claude', 'ferretry'),
    entry('codexNoExp', 'codex', 'ferretry'),
    entry('gone', 'claude', 'ferretry'),
    entry('boom', 'claude', 'ferretry'),
    entry('host', 'claude', 'host'),
    entry('broken', 'claude', 'ferretry', { unavailable: 'no store' }),
  ];
  const views = new Map<string, unknown>([
    ['ended', { view: { status: { word: 'needs_sign_in', ended: 'time_limit' } } }],
    ['signedout', { view: { status: { word: 'needs_sign_in' } } }],
    ['unreadable', { view: { status: { word: 'unknown', reason: 'credential_unreadable' } } }],
    // Claude's file says when its access token expires; 5 minutes left is inside the 10-minute lead
    [
      'claudeDue',
      {
        view: { status: { word: 'ok' } },
        local: { shape: { kind: 'tokens', hasAccess: true, hasRefresh: true, expiresAt: clock.nowMs() + 5 * 60_000 } },
      },
    ],
    // the same expiry in 5 minutes, but its file holds NO renewal token: nothing can renew it, a person must sign in
    [
      'claudeNoToken',
      {
        view: { status: { word: 'ok' } },
        local: { shape: { kind: 'tokens', hasAccess: true, hasRefresh: false, expiresAt: clock.nowMs() + 5 * 60_000 } },
      },
    ],
    // the provider refused it, though its file still holds a renewal token: a person must sign in
    [
      'claudeRefused',
      {
        view: { status: { word: 'needs_sign_in' } },
        local: { shape: { kind: 'tokens', hasAccess: true, hasRefresh: true, expiresAt: clock.nowMs() + 6 * 60_000 } },
      },
    ],
    // a Codex token whose exp cannot be read: Codex's own 8-day rule from last_refresh stands in (80 % = 6.4 d)
    [
      'codexNoExp',
      {
        view: { status: { word: 'ok' } },
        local: { codex: { state: 'tokens', lastRefreshAt: clock.nowMs() - 7 * 86_400_000 } },
      },
    ],
    [
      'codex',
      {
        view: { status: { word: 'ok' } },
        local: {
          codex: {
            state: 'tokens',
            lastRefreshAt: clock.nowMs() - 9 * 86_400_000,
            accessExpiresAt: clock.nowMs() + 86_400_000,
          },
        },
      },
    ],
  ]);
  const deps: HealthDeps = {
    catalog: {
      entries: async () => ({ entries }),
      entry: async (id: string) => {
        if (id === 'boom') throw new Error('catalog');
        return entries.find(candidate => candidate.id === id);
      },
    } as unknown as HealthDeps['catalog'],
    status: {
      healthRead: async (subject: { id: string }) => views.get(subject.id) ?? { view: { status: { word: 'ok' } } },
    } as never,
    renew: async id => {
      renewed.push(id);
      return 'advanced';
    },
    forgetLists: () => {
      forgotten += 1;
    },
    store: {
      load: async () => options.saved ?? {},
      save: async () => undefined,
    },
  };
  return { clock, jobs, published, marks, renewed, context, deps, forgotten: () => forgotten };
}

describe('registerHealth', () => {
  it('adds the one loop every minute (no jitter) and the first pass 20 s after start, both on the worker lane', () => {
    const s = setup();
    registerHealth(s.context, s.deps);
    should(s.jobs.map(job => job.id)).eql(['logins.health', 'logins.health-first']);
    should(HEALTH_INTERVAL_MS).equal(60_000);
    should(s.jobs[0]?.schedule).eql({ every: 60_000 });
    should(s.jobs[1]?.schedule).eql({ onceAfterStart: true, delay: 20_000 });
    should(s.jobs.every(job => job.lane === 'worker')).be.true();
  });

  it('a pass reads only the owned stores, tells Ferrets of an ended one, renews an idle Codex and publishes the change', async () => {
    const s = setup();
    const { health } = registerHealth(s.context, s.deps);
    await s.jobs[0]?.run(new AbortController().signal);
    await settle();
    should(s.marks).containEql('ended:ended:0:time_limit');
    should([...s.renewed].sort()).eql(['codex', 'codexNoExp']);
    // a Claude login that holds its renewal token renews itself on next use: no mark, nobody is asked
    should(health.peek('claudeDue')?.renewal?.last).be.undefined();
    should((await health.needsYouSoon()).map(login => login.id)).eql(['claudeNoToken', 'claudeRefused']);
    // one with NO renewal token is as it was: a person must sign in
    should(health.peek('claudeNoToken')?.renewal?.last?.result).equal('needs_you');
    should(health.peek('ended')?.ended?.reason).equal('time_limit');
    // a login nobody signed in, a file that could not be read, an entry the catalog lost or threw on judge nothing
    for (const id of ['signedout', 'unreadable', 'gone', 'boom']) should(health.peek(id)?.ended).be.undefined();
    should(health.peek('host')).be.undefined();
    should(health.peek('broken')).be.undefined();
    const changes = s.published.map(call => (call as [unknown, { loginId: string }])[1].loginId);
    should(changes).containEql('ended');
    should(s.published.every(call => (call as unknown[])[0] === LoginChanged)).be.true();
    should(s.forgotten()).be.above(0);
  });

  it("the terminal's own Claude sign-in is looked at beside the owned ones: marked on the second proving look a minute on, never renewed", async () => {
    const s = setup();
    const deps: HealthDeps = {
      ...s.deps,
      status: {
        ...s.deps.status,
        hostClaudeHealth: async () => ({ kind: 'ended', reason: 'refresh_expired', proof: 'x' }),
      } as never,
    };
    const { health } = registerHealth(s.context, deps);
    await s.jobs[0]?.run(new AbortController().signal);
    await settle();
    should(health.peek('host')?.ended).be.undefined();
    await s.clock.advance(60_000);
    await s.jobs[0]?.run(new AbortController().signal);
    await settle();
    should(health.peek('host')?.ended?.reason).equal('refresh_expired');
    should(s.marks).containEql('ended:host:0:refresh_expired');
    should(s.renewed).not.containEql('host');
    // only a Claude login in the terminal's folder is looked at: no owned login and no Codex one is marked from it
    for (const id of ['signedout', 'unreadable', 'broken']) should(health.peek(id)?.ended).be.undefined();
  });

  it("on a Mac the terminal's file is never looked at: an old dead file, two looks a minute apart, marks nothing", async () => {
    const s = setup({ platform: 'darwin' });
    let looked = 0;
    const deps: HealthDeps = {
      ...s.deps,
      status: {
        ...s.deps.status,
        hostClaudeHealth: async () => {
          looked += 1;
          return { kind: 'ended', reason: 'refresh_expired', proof: 'x' };
        },
      } as never,
    };
    const { health } = registerHealth(s.context, deps);
    await s.jobs[0]?.run(new AbortController().signal);
    await settle();
    await s.clock.advance(60_000);
    await s.jobs[0]?.run(new AbortController().signal);
    await settle();
    should(looked).equal(0);
    should(health.peek('host')).be.undefined();
    should(s.marks.filter(mark => mark.includes('host'))).eql([]);
  });

  it('the first pass is the same pass', async () => {
    const s = setup();
    registerHealth(s.context, s.deps);
    await s.jobs[1]?.run(new AbortController().signal);
    await settle();
    should(s.marks).containEql('ended:ended:0:time_limit');
  });

  it('without Ferrets nothing is marked and nothing is renewed (the roster is unknown)', async () => {
    const s = setup({ ferrets: false });
    registerHealth(s.context, s.deps);
    await s.jobs[0]?.run(new AbortController().signal);
    await settle();
    should(s.marks).eql([]);
    should(s.renewed).eql([]);
  });

  it('at start it tells Ferrets of every saved ended level before any read', async () => {
    const s = setup({
      saved: { ended: { signIn: 2, alive: false, ended: { signIn: 2, reason: 'time_limit', since: 1_000 } } },
    });
    registerHealth(s.context, s.deps);
    await settle();
    should(s.marks).eql(['ended:ended:2:time_limit']);
  });

  it('a login that comes back alive is restored with its new number', async () => {
    const s = setup({
      saved: { codex: { signIn: 0, alive: false, ended: { signIn: 0, reason: 'time_limit', since: 1_000 } } },
    });
    const { health } = registerHealth(s.context, s.deps);
    await settle();
    await s.jobs[0]?.run(new AbortController().signal);
    await settle();
    should(health.peek('codex')?.signInCounter).equal(1);
    should(s.marks).containEql('restored:codex:1');
  });
});

describe('registerHealth: the renew-now door reads the catalog and the roster', () => {
  const ferretOn = (id: string, login: string) => ({ id, login, state: 'working' });

  it('names the refusal for a login that is unknown, not Ferretry-kept, or that the catalog could not look up', async () => {
    const s = setup();
    const { health } = registerHealth(s.context, s.deps);
    should(await health.renewNow('nobody', 'f1')).eql({ outcome: 'refused', why: 'unknown_login' });
    should(await health.renewNow('host', 'f1')).eql({ outcome: 'refused', why: 'not_owned' });
    should(await health.renewNow('broken', 'f1')).eql({ outcome: 'refused', why: 'not_owned' });
    should(s.renewed).eql([]);
    // a catalog that cannot be read is "could not look it up", never "no such login"
    const failing = setup();
    const unreadable = registerHealth(failing.context, {
      ...failing.deps,
      catalog: {
        ...failing.deps.catalog,
        entries: async () => {
          throw new Error('catalog');
        },
      },
    });
    should(await unreadable.health.renewNow('codex', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    should(failing.renewed).eql([]);
  });

  it('renews a Codex login on the reporter alone: its own ferret is left out of the roster question, any other is not', async () => {
    const reporterOnly = setup({ roster: [ferretOn('f1', 'codex'), ferretOn('f9', 'other')] });
    const first = registerHealth(reporterOnly.context, reporterOnly.deps);
    should(await first.health.renewNow('codex', 'f1')).eql({ outcome: 'renewed' });
    should(reporterOnly.renewed).eql(['codex']);
    const another = setup({ roster: [ferretOn('f1', 'codex'), ferretOn('f2', 'codex')] });
    const second = registerHealth(another.context, another.deps);
    should(await second.health.renewNow('codex', 'f1')).eql({ outcome: 'refused', why: 'others_live' });
    should(another.renewed).eql([]);
  });

  it('without Ferrets the roster is unknown, so a Codex login is others_live; Claude is needs_you with or without it', async () => {
    const s = setup({ ferrets: false });
    const { health } = registerHealth(s.context, s.deps);
    should(await health.renewNow('codex', 'f1')).eql({ outcome: 'refused', why: 'others_live' });
    should(await health.renewNow('claudeDue', 'f1')).eql({ outcome: 'needs_you' });
    // nothing was tried, so nothing is written down for a login that renews itself
    should(health.peek('claudeDue')?.renewal?.last).be.undefined();
    should(await health.renewNow('ended', 'f1')).eql({ outcome: 'ended' });
  });
});

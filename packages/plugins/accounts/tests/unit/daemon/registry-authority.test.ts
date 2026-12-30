import { describe, expect, test } from 'bun:test';
import { AccountListSchema, type SignInRuleRecord, type SignInChain } from '../../../contract/routes/index.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';
import { RegistryAuthority } from '../../../daemon/features/registry-run/lib/authority.ts';
import { JustInTimeGrants } from '../../../daemon/lib/just-in-time/service.ts';
import { JustInTimeLedger } from '../../../daemon/lib/just-in-time/ledger.ts';
const NOW = Date.parse('2026-12-21T09:00:00.000Z');
const listing = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [
    {
      id: 'NPM',
      label: 'npm',
      kind: 'api-key',
      fields: { password: true },
      factors: [],
      signIns: ['si_0000000000000001'],
      createdAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
    },
  ],
  signIns: [
    {
      id: 'si_0000000000000001',
      account: 'NPM',
      place: { kind: 'site', domains: ['registry.npmjs.org'], match: [] },
      method: { kind: 'password' },
      createdAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
    },
  ],
});
const signIn = listing.signIns[0]!;
const rule = (scope: SignInRuleRecord['body']['scope'] = { kind: 'project', project: 'p1' }) =>
  ({
    body: {
      id: 'sr_0000000000000001',
      revision: 1,
      surface: 'page',
      signIn: signIn.id,
      fields: ['password'],
      pins: { account: signIn.account, placeKeys: ['registry.npmjs.org'] },
      scope,
      ...(scope.kind === 'project' ? { projectFill: true } : {}),
      createdAt: new Date(NOW - 1000).toISOString(),
      expiresAt: new Date(NOW + 100_000).toISOString(),
    },
    usage: { count: 0 },
  }) as SignInRuleRecord;
function rig() {
  let setting: AccountSwitch = 'auto';
  let project: string | undefined = 'p1';
  let records = [rule()];
  let verified = true;
  let live = true;
  let present = true;
  let duringCheck = async () => {};
  let duringUse = async () => {};
  let uses = 0;
  let verdict = { kind: 'clear', because: 'automatic' } as Awaited<ReturnType<JustInTimeGrants['need']>>;
  const auth = new RegistryAuthority({
    grants: { need: async () => verdict, lease: () => () => live },
    rules: {
      used: async () => {
        await duringUse();
        uses++;
        records = records.map(record => ({ ...record, usage: { ...record.usage, count: record.usage.count + 1 } }));
      },
      fillable: () => records,
      verified: () => verified,
      fillCheck: async () => {
        await duringCheck();
        return 'ok';
      },
    },
    switchOf: () => setting,
    projectOf: async () => project,
    listing: async () => (present ? listing : { accounts: [], signIns: [] }),
    now: () => NOW,
  });
  return {
    auth,
    used: () => uses,
    use: (fn: () => Promise<void>) => {
      duringUse = fn;
    },
    acquire: () => auth.acquire('f1', signIn, 'npm', 'registry.npmjs.org'),
    setting: (s: AccountSwitch) => {
      setting = s;
    },
    project: (p?: string) => {
      project = p;
    },
    records: (r: SignInRuleRecord[]) => {
      records = r;
    },
    unverify: () => {
      verified = false;
    },
    revoke: () => {
      live = false;
    },
    remove: () => {
      present = false;
    },
    check: (fn: () => Promise<void>) => {
      duringCheck = fn;
    },
    verdict: (v: typeof verdict) => {
      verdict = v;
    },
  };
}
describe('registry authorization is scoped and checked at use', () => {
  test('matches an exact host and the stamped project, refusing wrong and unknown projects', async () => {
    const w = rig();
    expect(await w.acquire()).toHaveProperty('lease');
    w.project('p2');
    expect(await w.acquire()).toMatchObject({ status: 'refused' });
    w.project();
    expect(await w.acquire()).toMatchObject({ status: 'refused' });
    w.project('p1');
    w.records([
      { ...rule(), body: { ...rule().body, pins: { ...rule().body.pins, placeKeys: ['registry.npmjs.org.evil'] } } },
    ]);
    expect(await w.acquire()).toMatchObject({ status: 'refused' });
  });
  test('accepts any/session scope only for its declared session and refuses non-page/wrong account/sign-in/expired/used-up/unverified rules', async () => {
    for (const scope of [{ kind: 'any' }, { kind: 'session', session: 'f1' }] as const) {
      const w = rig();
      w.records([rule(scope)]);
      expect(await w.acquire()).toHaveProperty('lease');
    }
    const w = rig();
    w.records([rule({ kind: 'session', session: 'other' })]);
    expect(await w.acquire()).toMatchObject({ status: 'refused' });
    for (const record of [
      { ...rule(), body: { ...rule().body, surface: 'terminal' } },
      { ...rule(), body: { ...rule().body, signIn: 'si_0000000000000002' } },
      { ...rule(), body: { ...rule().body, pins: { ...rule().body.pins, account: 'OTHER' } } },
      { ...rule(), body: { ...rule().body, fields: ['username'] } },
      { ...rule(), body: { ...rule().body, expiresAt: new Date(NOW).toISOString() } },
      { ...rule(), body: { ...rule().body, uses: 0 } },
      { ...rule(), suspended: { because: 'proof-invalid' } },
    ]) {
      const x = rig();
      x.records([record as SignInRuleRecord]);
      expect(await x.acquire()).toMatchObject({ status: 'refused' });
    }
    const u = rig();
    u.unverify();
    expect(await u.acquire()).toMatchObject({ status: 'refused' });
  });
  test('a live lease dies on rule revocation, new revision, suspension, switch change, project change or account removal', async () => {
    for (const change of [
      (w: ReturnType<typeof rig>) => w.records([]),
      (w: ReturnType<typeof rig>) => w.records([{ ...rule(), body: { ...rule().body, revision: 2 } }]),
      (w: ReturnType<typeof rig>) => w.unverify(),
      (w: ReturnType<typeof rig>) => w.revoke(),
      (w: ReturnType<typeof rig>) => w.setting('never'),
      (w: ReturnType<typeof rig>) => w.project('p2'),
      (w: ReturnType<typeof rig>) => w.remove(),
    ]) {
      const w = rig();
      const answer = await w.acquire();
      expect(answer).toHaveProperty('lease');
      if (!('lease' in answer)) throw new Error('no lease');
      change(w);
      expect(await answer.lease.check()).toBe(false);
      expect(answer.lease.holds()).toBe(false);
    }
  });
  test('revocation during the last asynchronous rule proof prevents authorization', async () => {
    const w = rig();
    w.check(async () => w.revoke());
    expect(await w.acquire()).toMatchObject({ status: 'refused' });
  });
  test('Never refuses and Ask first preserves waiting/refusal/clear verdicts', async () => {
    const w = rig();
    w.setting('never');
    expect(await w.acquire()).toMatchObject({ status: 'refused' });
    w.setting('ask-first');
    w.verdict({ kind: 'asked', ask: 'a1', covers: [signIn.id] });
    expect(await w.acquire()).toMatchObject({ status: 'waiting', request: 'a1' });
    w.verdict({ kind: 'unavailable', message: 'gone' });
    expect(await w.acquire()).toMatchObject({ status: 'refused', why: 'gone' });
    w.verdict({ kind: 'clear', because: 'granted' });
    expect(await w.acquire()).toHaveProperty('lease');
  });
});

describe('just-in-time registry lease generations', () => {
  const chain: SignInChain = {
    profile: 'registry',
    root: signIn.id,
    target: signIn.id,
    needs: [signIn.id],
    nodes: [{ signIn: signIn.id, account: { id: signIn.account, label: 'npm' }, place: signIn.place, signedIn: false }],
  };
  test('revoke and stop invalidate outstanding authority immediately, including when auto or a new grant follows', async () => {
    for (const auto of [true, false]) {
      const ledger = new JustInTimeLedger();
      let now = NOW;
      const grants = new JustInTimeGrants({
        ledger,
        asks: {} as never,
        strength: () => 'app',
        switchOf: () => (auto ? 'auto' : 'ask-first'),
        nowMs: () => now,
      });
      ledger.grant({ ferret: 'f1', profile: 'registry', root: signIn.id }, [signIn.id], now);
      const held = grants.lease('f1', chain);
      expect(held()).toBe(true);
      const revoked = grants.revoke('f1', 'registry', signIn.id);
      expect(held()).toBe(false);
      await revoked;
      ledger.grant({ ferret: 'f1', profile: 'registry', root: signIn.id }, [signIn.id], now);
      expect(held()).toBe(false);
      const stopped = grants.lease('f1', chain);
      await grants.ferretEnded('f1');
      expect(stopped()).toBe(false);
      if (!auto) {
        ledger.grant({ ferret: 'f1', profile: 'registry', root: signIn.id }, [signIn.id], now);
        const expired = grants.lease('f1', chain);
        now += 9 * 3_600_000;
        expect(expired()).toBe(false);
      }
    }
  });
  test('Never always wins, and the explicit off strength remains a live just-in-time policy', () => {
    let setting: AccountSwitch = 'never';
    const grants = new JustInTimeGrants({
      ledger: new JustInTimeLedger(),
      asks: {} as never,
      strength: () => 'off',
      switchOf: () => setting,
      nowMs: () => NOW,
    });
    const held = grants.lease('f1', chain);
    expect(held()).toBe(false);
    setting = 'ask-first';
    expect(held()).toBe(true);
  });
});

describe('registry standing-rule usage', () => {
  test('claims once at spawn, persists usage, and prevents two pending runs from spending a last use', async () => {
    const w = rig();
    w.records([{ ...rule(), body: { ...rule().body, uses: 1 } }]);
    const first = await w.acquire();
    const second = await w.acquire();
    if (!('lease' in first) || !('lease' in second)) throw new Error('expected leases');
    const write = Promise.withResolvers<void>();
    w.use(async () => await write.promise);
    expect(first.lease.claim()).toBe(true);
    expect(first.lease.claim()).toBe(false);
    expect(second.lease.holds()).toBe(false);
    expect(second.lease.claim()).toBe(false);
    write.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(w.used()).toBe(1);
    expect(second.lease.holds()).toBe(false);
  });
  test('several in-flight uses remain counted until their individual writes land', async () => {
    const w = rig();
    w.records([{ ...rule(), body: { ...rule().body, uses: 3 } }]);
    const a = await w.acquire();
    const b = await w.acquire();
    if (!('lease' in a) || !('lease' in b)) throw new Error('expected leases');
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    let n = 0;
    w.use(async () => await (n++ === 0 ? first.promise : second.promise));
    expect(a.lease.claim()).toBe(true);
    expect(b.lease.claim()).toBe(true);
    first.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(w.used()).toBe(1);
    second.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(w.used()).toBe(2);
  });
  test('an Ask-first grant claims without using a standing rule and cannot claim twice', async () => {
    const w = rig();
    w.setting('ask-first');
    w.verdict({ kind: 'clear', because: 'granted' });
    const answer = await w.acquire();
    if (!('lease' in answer)) throw new Error('expected grant');
    expect(answer.lease.claim()).toBe(true);
    expect(answer.lease.claim()).toBe(false);
    expect(w.used()).toBe(0);
  });
});

test('an unavailable standing-rule proof refuses the registry use', async () => {
  const w = rig();
  w.check(async () => {
    throw new Error('proof registry unavailable');
  });
  expect(await w.acquire()).toMatchObject({ status: 'refused' });
});

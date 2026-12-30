import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { type ApplyingAnswer, AskIdSchema, RequestRaiseSchema } from '@ferretry/core-asks/contract/v2';
import {
  type AccountKey,
  SignInRuleBodySchema,
  type SignInRuleDraft,
  type SignInRuleRecord,
  type SignInRuleId,
} from '../../../../contract/routes/index.ts';
import { RuleSignInGrants } from '../../../../daemon/lib/sign-in-grants/rules.ts';
import { SignInGrantLedger } from '../../../../daemon/lib/sign-in-grants/ledger.ts';
import { RegistryAuthority } from '../../../../daemon/features/registry-run/lib/authority.ts';
import { approvedSwitch, DEVICE, deviceOwner, evidenceFor, GITHUB, HOST_OWNER, KEY, NOW, world } from './support.ts';

const PROJECT = '3f6f2a8e-0000-4000-8000-000000000001';
const FERRET = 'mvv6b4qw-49d0158d';
const DAY = 86_400_000;
const LIFE = 15 * 60_000;
// The first red run uses these future service methods through a structural test port; no implementation is imported.
type ProjectRules = Awaited<ReturnType<typeof world>>['service'] & {
  projectFillAllowed(id: SignInRuleId, revision: number, ferret: string): boolean;
  applyProjectFill(answer: ApplyingAnswer): Promise<'applied' | { refused: string }>;
};

async function rig(scope: SignInRuleDraft['scope'] = { kind: 'project', project: PROJECT }, mayDecline = true) {
  const store = new StubAsksV2Store();
  const clock = { now: NOW };
  store.at = () => new Date(clock.now).toISOString() as ReturnType<typeof store.at>;
  const asks = store.view('accounts');
  const raised: ReturnType<typeof RequestRaiseSchema.parse>[] = [];
  asks.raiseRequest = async (input, meta) => {
    const request = RequestRaiseSchema.parse(input);
    raised.push(request);
    const ref = await asks.raise(
      {
        kind: 'permission',
        title: request.title,
        why: 'Confirm this project sign-in rule with your passkey.',
        context: `${request.premise}\n${request.context}`,
        raisedBy: 'daemon',
      },
      { ...meta, raiseKey: request.raiseKey },
    );
    return { id: ref, etag: `${ref}.v1`, joined: false, covered: false };
  };
  const w = await world({ asks, projectName: async () => 'Maple', mayDeclineProjectFill: async () => mayDecline });
  const service = w.service as ProjectRules;
  asks.registerSource({ apply: answer => service.applyProjectFill(answer) });
  await approvedSwitch(w, { signIn: GITHUB, fields: ['username', 'password'], scope, uses: 8 });
  const record = w.store.document!.rules[0]!;
  // This is an authentic pre-update body: remove the new opt-in, then sign those bytes with the fixture passkey.
  const { projectFill: _word, ...oldBody } = record.body as SignInRuleRecord['body'] & { projectFill?: true };
  const { canonicalSignInRule, signInRuleChallenge, signInRuleSubject } = await import(
    '../../../../contract/routes/index.ts'
  );
  const canonical = canonicalSignInRule(oldBody);
  if (!canonical.ok) throw new Error(canonical.reason);
  const challenge = signInRuleChallenge(record.proof.nonce, signInRuleSubject(record.proof.stage, canonical.text));
  w.store.document = {
    v: 1,
    rules: [
      { ...record, body: oldBody, proof: { ...record.proof, signature: Buffer.from(challenge).toString('base64url') } },
    ],
  };
  await service.load();
  const source = new RuleSignInGrants({
    rules: service,
    ledger: new SignInGrantLedger(),
    keys: async () => KEY as AccountKey,
    switchAuto: () => true,
    terminal: () => true,
    stampedProject: async () => PROJECT,
    clock: { now: () => w.clock.now },
  });
  const fill = (ferret = FERRET) =>
    source.holds(source.of(ferret)[0]!, {
      sessionId: ferret,
      project: PROJECT,
      roles: ['password'],
      now: w.clock.now,
    });
  const drain = async () => {
    await service.list(HOST_OWNER);
  };
  return {
    ...w,
    service,
    storeAsks: store,
    asks,
    raised,
    fill,
    source,
    drain,
    record: w.store.document.rules[0]!,
    advance: (ms: number) => {
      clock.now += ms;
      w.clock.now += ms;
    },
  };
}

async function reapprove(w: Awaited<ReturnType<typeof rig>>) {
  const record = w.store.document!.rules[0]!;
  const draft = {
    signIn: GITHUB,
    fields: ['password'],
    replaces: record.body.id,
    projectFill: true,
  } as SignInRuleDraft;
  const stage = await w.service.stage(deviceOwner(), draft);
  const challenge = w.service.challengeOf(stage.stage, DEVICE)!;
  const view = await w.service.commit(deviceOwner(), stage.stage, () => evidenceFor(challenge));
  return { stage, view };
}

describe('project rules need their owner’s signed approval for stamped ferrets', () => {
  test('an old project rule refuses two ferrets and raises just one named default-deny Request', async () => {
    const w = await rig();
    expect(w.fill()).toBe(false);
    expect(w.fill('mvv6b4qw-49d0158e')).toBe(false);
    await w.drain();
    expect(w.raised).toHaveLength(1);
    expect(JSON.stringify(w.raised[0])).toContain('github.com');
    expect(JSON.stringify(w.raised[0])).toContain('Maple');
    expect(JSON.stringify(w.raised[0])).not.toContain(PROJECT);
    expect(w.raised[0]?.request.default).toBe('deny');
    expect(Date.parse(w.raised[0]!.request.expiresAt!) - NOW).toBe(LIFE);
  });

  test('Allow goes through the passkey, keeping pins, end date, narrowing and spent uses', async () => {
    const w = await rig();
    await w.service.used(w.record.body.id, 1, FERRET);
    await w.service.narrow(deviceOwner(), w.record.body.id, { uses: 5 });
    w.advance(5_000);
    const before = w.store.document!.rules[0]!;
    const { stage } = await reapprove(w);
    const after = w.store.document!.rules[0]!;
    expect(after.body).toMatchObject({
      id: before.body.id,
      revision: 2,
      pins: before.body.pins,
      fields: before.body.fields,
      expiresAt: before.body.expiresAt,
      projectFill: true,
      createdAt: before.body.createdAt,
    });
    expect(after.narrowed).toEqual(before.narrowed);
    expect(after.usage).toEqual(before.usage);
    expect(stage.does).toContain('for every ferret of Maple');
    expect(w.fill()).toBe(true);
    expect(w.raised).toHaveLength(0);
  });

  test('No is durable, suppresses later requests and names the project on the Settings row', async () => {
    const w = await rig();
    w.fill();
    await w.drain();
    const ask = AskIdSchema.parse([...w.storeAsks.asks.keys()][0]);
    await w.storeAsks
      .view('agenda')
      .answer(ask, { effect: 'choose', choice: 'no' }, { requestId: 'owner-no', by: `device:${DEVICE}` });
    await w.service.load();
    w.advance(2 * DAY);
    expect(w.fill()).toBe(false);
    await w.drain();
    expect(w.raised).toHaveLength(1);
    expect(w.store.document).toHaveProperty('projectFillDeclined');
    expect((await w.service.list(HOST_OWNER)).rules[0]).toMatchObject({
      projectFill: { project: 'Maple', declined: true },
    });
    await reapprove(w);
    expect(w.fill()).toBe(true);
  });

  test('only an unanswered expiry may be raised again, after a whole day', async () => {
    const w = await rig();
    w.fill();
    await w.drain();
    w.advance(LIFE + DAY - 1);
    w.fill();
    await w.drain();
    expect(w.raised).toHaveLength(1);
    w.advance(1);
    w.fill();
    await w.drain();
    expect(w.raised).toHaveLength(2);
  });

  test('a new project rule signs the word; adding it by hand does not pass its old proof', async () => {
    const w = await rig();
    const old = w.store.document!.rules[0]!;
    expect(SignInRuleBodySchema.safeParse({ ...old.body, projectFill: true }).success).toBe(true);
    w.store.document = { v: 1, rules: [{ ...old, body: { ...old.body, projectFill: true } as typeof old.body }] };
    await w.service.load();
    expect(w.service.verified(old.body.id, 1)).toBe(false);
    expect(w.fill()).toBe(false);
    const fresh = await world({ projectName: async () => 'Maple' });
    await approvedSwitch(fresh, { signIn: GITHUB, fields: ['password'], scope: { kind: 'project', project: PROJECT } });
    expect(fresh.store.document!.rules[0]!.body).toHaveProperty('projectFill', true);
  });

  test('any and session rules remain unchanged through load, sweep and a write', async () => {
    for (const scope of [{ kind: 'any' }, { kind: 'session', session: FERRET }] as const) {
      const w = await rig(scope);
      const bytes = JSON.stringify(w.store.document);
      await w.service.load();
      w.service.sweep();
      await w.service.flush();
      expect(JSON.stringify(w.store.document)).toBe(bytes);
      const before = structuredClone(w.store.document!.rules[0]!);
      await w.service.used(before.body.id, before.body.revision, FERRET);
      expect(w.store.document!.rules[0]!.body).toEqual(before.body);
      expect(Object.keys(w.store.document!)).toEqual(['v', 'rules']);
      expect(w.fill()).toBe(true);
      expect(w.store.document!.rules[0]!.body).not.toHaveProperty('projectFill');
      expect(w.raised).toHaveLength(0);
    }
  });

  test('two devices racing Allow and No settle one answer', async () => {
    const w = await rig();
    w.fill();
    await w.drain();
    const ask = AskIdSchema.parse([...w.storeAsks.asks.keys()][0]);
    const owner = w.storeAsks.view('agenda');
    const stage = await w.service.stage(deviceOwner(), {
      signIn: GITHUB,
      fields: ['password'],
      replaces: w.record.body.id,
      projectFill: true,
      projectFillRequest: { ask, version: w.storeAsks.asks.get(ask)!.full.version },
    });
    const challenge = w.service.challengeOf(stage.stage, DEVICE)!;
    const results = await Promise.allSettled([
      w.service.commit(deviceOwner(), stage.stage, () => evidenceFor(challenge)),
      owner.answer(ask, { effect: 'choose', choice: 'no' }, { requestId: 'second', by: 'device:other' }),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const approved = w.storeAsks.asks.get(ask)!.full.closeReason === 'approved';
    expect(w.storeAsks.answers.length + Number(approved)).toBe(1);
    expect(w.fill()).toBe(approved);
  });

  test('registry authority also refuses the old project rule and raises its Request', async () => {
    const w = await rig();
    const signIn = w.state.listing.signIns.find(each => each.id === GITHUB)!;
    const authority = new RegistryAuthority({
      rules: w.service,
      grants: { need: async () => ({ kind: 'clear', because: 'automatic' }), lease: () => () => true },
      switchOf: () => 'auto',
      projectOf: async () => PROJECT,
      listing: async () => ({ accounts: [], signIns: [] }),
      now: () => w.clock.now,
    });
    const result = await authority.acquire(FERRET, signIn, 'Maple account', 'github.com');
    expect(result).toMatchObject({ status: 'refused' });
    await w.drain();
    expect(w.raised).toHaveLength(1);
  });

  test('codes turned off are not signed anew, even if the unsigned narrowing is removed afterwards', async () => {
    const w = await rig();
    const { totpKey } = await import('./support.ts');
    w.state.listing = {
      ...w.state.listing,
      accounts: w.state.listing.accounts.map(account =>
        account.id === 'GITHUB_WORK'
          ? { ...account, factors: [totpKey('tf_000000000001', new Date(NOW).toISOString())] }
          : account,
      ),
    } as never;
    await w.service.revoke(deviceOwner(), w.record.body.id);
    await approvedSwitch(w, {
      signIn: GITHUB,
      fields: ['password'],
      totp: true,
      totpAcknowledged: true,
      scope: { kind: 'project', project: PROJECT },
    });
    const current = w.store.document!.rules[0]!;
    await w.service.dropSwitchCodes(deviceOwner(), current.body.pins.account);
    // Re-approve the older revision's body, preserving the durable codes-off decision.
    await reapprove(w);
    const made = w.store.document!.rules[0]!;
    expect(made.body.fields).not.toContain('totp');
    expect(made.body.codes).toBeUndefined();
    const { narrowed: _narrowed, ...edited } = made;
    w.store.document = { v: 1, rules: [edited] };
    await w.service.load();
    expect(w.source.of(FERRET)[0]!.fields.has('totp')).toBe(false);
  });

  test('Allow keeps a scripted page dirty, while the same approval without a script fills', async () => {
    const w = await rig();
    expect(w.fill()).toBe(false);
    await w.drain();
    // Hold the persisted taint behind the source's synchronous taint, as during the final write race.
    w.service.scriptedOn = async () => undefined;
    w.source.scriptedOn('github.com');
    w.advance(5_000);
    await reapprove(w);
    expect(w.fill()).toBe(false);
    const clean = await rig();
    await reapprove(clean);
    expect(clean.fill()).toBe(true);
  });

  test('a limited device’s generic No cannot write the durable decline', async () => {
    const w = await rig(undefined, false);
    w.fill();
    await w.drain();
    const ask = AskIdSchema.parse([...w.storeAsks.asks.keys()][0]);
    await expect(
      w.storeAsks
        .view('agenda')
        .answer(ask, { effect: 'choose', choice: 'no' }, { requestId: 'limited-no', by: 'device:limited' }),
    ).rejects.toThrow();
    expect(w.store.document!.projectFillDeclined).toBeUndefined();
    expect(w.storeAsks.asks.get(ask)!.full.state).toBe('open');
  });

  test('approving from Accounts closes the waiting Request, and its stale No cannot count', async () => {
    const w = await rig();
    w.fill();
    await w.drain();
    const ask = AskIdSchema.parse([...w.storeAsks.asks.keys()][0]);
    await reapprove(w);
    expect(w.storeAsks.asks.get(ask)!.full.closeReason).toBe('approved');
    expect(w.fill()).toBe(true);
    await expect(
      w.storeAsks
        .view('agenda')
        .answer(ask, { effect: 'choose', choice: 'no' }, { requestId: 'late-no', by: 'device:other' }),
    ).rejects.toThrow();
    expect(w.store.document!.projectFillDeclined).toBeUndefined();
  });

  test('a card answered No on another device cannot be used to stage a later Allow', async () => {
    const w = await rig();
    w.fill();
    await w.drain();
    const ask = AskIdSchema.parse([...w.storeAsks.asks.keys()][0]);
    await w.storeAsks
      .view('agenda')
      .answer(ask, { effect: 'choose', choice: 'no' }, { requestId: 'no-before-stage', by: 'device:other' });
    await expect(
      w.service.stage(deviceOwner(), {
        signIn: GITHUB,
        fields: ['password'],
        replaces: w.record.body.id,
        projectFill: true,
        projectFillRequest: { ask, version: 1 },
      }),
    ).rejects.toThrow('already answered');
    expect(w.fill()).toBe(false);
  });
});

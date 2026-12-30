/** One real asks.sqlite: the clock's default is not a pressed No, the etag is real, and a later No survives forever. */
import { expect, test } from 'bun:test';
import { requestsRig } from '../../../../../core/asks/tests/unit/daemon/requests/support.ts';
import { canonicalSignInRule, signInRuleChallenge, signInRuleSubject } from '../../../contract/routes/index.ts';
import { approvedSwitch, GITHUB, HOST_OWNER, NOW, world } from '../../unit/daemon/sign-in-rules/support.ts';

const PROJECT = '3f6f2a8e-0000-4000-8000-000000000001';
const LIFE = 15 * 60_000;
const DAY = 86_400_000;

test('real Request expiry waits a day, while a pressed No never raises again', async () => {
  const r = await requestsRig({ topicsLive: () => false });
  r.at = NOW;
  try {
    const base = r.rig.service().view('accounts');
    const asks = {
      ...base,
      raiseRequest: (
        input: Parameters<NonNullable<typeof base.raiseRequest>>[0],
        meta: Parameters<NonNullable<typeof base.raiseRequest>>[1],
      ) => r.requests.raise('accounts', input, meta),
      readAgenda: (id: Parameters<NonNullable<typeof base.readAgenda>>[0]) =>
        r.topics.readAgenda(id, { existing: false }),
    };
    const w = await world({ asks, projectName: async () => 'Maple' });
    asks.registerSource({ apply: answer => w.service.applyProjectFill(answer) });
    await approvedSwitch(w, { signIn: GITHUB, fields: ['password'], scope: { kind: 'project', project: PROJECT } });
    const made = w.store.document!.rules[0]!;
    const { projectFill: _word, ...oldBody } = made.body;
    const canonical = canonicalSignInRule(oldBody);
    if (!canonical.ok) throw new Error(canonical.reason);
    const challenge = signInRuleChallenge(made.proof.nonce, signInRuleSubject(made.proof.stage, canonical.text));
    w.store.document = {
      v: 1,
      rules: [
        { ...made, body: oldBody, proof: { ...made.proof, signature: Buffer.from(challenge).toString('base64url') } },
      ],
    };
    await w.service.load();
    const attempt = async () => {
      expect(w.service.projectFillAllowed(made.body.id, 1, 'maple-ferret')).toBe(false);
      await w.service.list(HOST_OWNER);
    };
    const all = () =>
      asks.find({
        keyPrefix: `accounts.rule-project-fill:${made.body.id}:1:`,
        state: ['open', 'answered', 'dismissed', 'archived'],
      });
    await attempt();
    await attempt();
    expect((await all()).rows).toHaveLength(1);
    const first = (await all()).rows[0]!;
    r.at += LIFE;
    w.clock.now = r.at;
    expect(await r.requests.expireDue()).toBe(1);
    expect((await asks.readAgenda(first.id))?.request?.expired?.default).toBe('deny');
    expect(w.store.document!.projectFillDeclined).toBeUndefined();
    r.at += DAY - 1;
    w.clock.now = r.at;
    await attempt();
    expect((await all()).rows).toHaveLength(1);
    r.at += 1;
    w.clock.now = r.at;
    await attempt();
    expect((await all()).rows).toHaveLength(2);
    const second = (await all()).rows.find(row => row.id !== first.id)!;
    const pending = (await w.service.list(HOST_OWNER)).rules[0]!.projectFill!.request!;
    const read = await asks.readAgenda(second.id);
    expect(pending.etag).toBe(read!.etag);
    await r.topics.answerAgenda(
      'agenda',
      second.id,
      { etag: read!.etag, reply: { type: 'choice', choice: 'no' } },
      { requestId: 'owner-no-real', by: 'host' },
    );
    expect(w.store.document!.projectFillDeclined).toHaveLength(1);
    r.at += 2 * DAY;
    w.clock.now = r.at;
    await w.service.load();
    await attempt();
    expect((await all()).rows).toHaveLength(2);
  } finally {
    await r.dispose();
  }
}, 120_000);

test('the real store settles one of a proof-first Allow and another device’s No', async () => {
  const r = await requestsRig({ topicsLive: () => false });
  r.at = NOW;
  try {
    const base = r.rig.service().view('accounts');
    const asks = {
      ...base,
      raiseRequest: (
        input: Parameters<NonNullable<typeof base.raiseRequest>>[0],
        meta: Parameters<NonNullable<typeof base.raiseRequest>>[1],
      ) => r.requests.raise('accounts', input, meta),
      readAgenda: (id: Parameters<NonNullable<typeof base.readAgenda>>[0]) =>
        r.topics.readAgenda(id, { existing: false }),
    };
    const w = await world({ asks, projectName: async () => 'Maple' });
    asks.registerSource({ apply: answer => w.service.applyProjectFill(answer) });
    await approvedSwitch(w, { signIn: GITHUB, fields: ['password'], scope: { kind: 'project', project: PROJECT } });
    const record = w.store.document!.rules[0]!;
    const { projectFill: _word, ...oldBody } = record.body;
    const canonical = canonicalSignInRule(oldBody);
    if (!canonical.ok) throw new Error(canonical.reason);
    const oldChallenge = signInRuleChallenge(record.proof.nonce, signInRuleSubject(record.proof.stage, canonical.text));
    w.store.document = {
      v: 1,
      rules: [
        {
          ...record,
          body: oldBody,
          proof: { ...record.proof, signature: Buffer.from(oldChallenge).toString('base64url') },
        },
      ],
    };
    await w.service.load();
    w.service.projectFillAllowed(record.body.id, 1, 'maple-ferret');
    const pending = (await w.service.list(HOST_OWNER)).rules[0]!.projectFill!.request!;
    const { deviceOwner, DEVICE, evidenceFor } = await import('../../unit/daemon/sign-in-rules/support.ts');
    const stage = await w.service.stage(deviceOwner(), {
      signIn: GITHUB,
      fields: ['password'],
      replaces: record.body.id,
      projectFill: true,
      projectFillRequest: { ask: pending.ask, version: pending.version },
    });
    const challenge = w.service.challengeOf(stage.stage, DEVICE)!;
    const outcomes = await Promise.allSettled([
      w.service.commit(deviceOwner(), stage.stage, () => evidenceFor(challenge)),
      r.topics.answerAgenda(
        'agenda',
        pending.ask as never,
        { etag: pending.etag, reply: { type: 'choice', choice: 'no' } },
        { requestId: 'race-no-real', by: 'host' },
      ),
    ]);
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const made = w.store.document!.rules[0]!;
    expect(
      Number(made.body.projectFill === true) + Number((w.store.document!.projectFillDeclined?.length ?? 0) > 0),
    ).toBe(1);
    const ended = await asks.show(pending.ask as never);
    expect(ended!.state).not.toBe('open');
  } finally {
    await r.dispose();
  }
}, 120_000);

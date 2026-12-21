import { describe, it } from 'bun:test';
import { STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { ferretStanding } from '@ferretry/core-gate/contract/testing';
import type { CallStanding, FerretId } from '@ferretry/kernel/contract';
import should from 'should';
import type { SignInRuleDraft } from '../../../../contract/routes/index.ts';
import { signInRuleRoutes } from '../../../../daemon/lib/runtime/mounts/sign-in-rules.ts';
import { AccountSwitchIsNever } from '../../../../daemon/lib/account-defaults.ts';
import {
  approved,
  DEVICE,
  deviceOwner,
  evidenceFor,
  GITHUB,
  listing,
  DRAFT as PAGE_DRAFT,
  SUDO,
  account,
  T,
  totpKey,
  UNTAPPED,
  world as rulesWorld,
} from '../sign-in-rules/support.ts';
import { allowedDevice, driverOf, machine, without as deviceWithout } from './driver.ts';

/**
 * The owner's standing sign-in rule routes, driven on the route table with a real SignInRuleService. Only the ports
 * are fakes: the rules file, the accounts listing, the passkey registry. A website sign-in has no rule of its own since W1-12b,
 * so the rule lifecycle here is a sudo rule's; the page-refusal tests are at the end.
 */

const without = (...capabilities: string[]) => deviceWithout(capabilities, {}, DEVICE);
const phone = (claims: Parameters<typeof allowedDevice>[0] = {}) => allowedDevice(claims, DEVICE);

async function mounted(options: Parameters<typeof rulesWorld>[0] = {}) {
  const w = await rulesWorld(options);
  return { w, call: driverOf(signInRuleRoutes(w.service, async () => undefined)) };
}

/** The one kind of rule made by hand: sudo (the password only, 7 days at most). */
const DRAFT: SignInRuleDraft = { signIn: SUDO, fields: ['password'] };
const stageRoute = '/v1/sign-in-rules/stages/:stage';
const ruleRoute = '/v1/sign-in-rules/:id';

/** Stages the draft from the device that will approve it, answering the stage id. */
async function stagedBy(m: Awaited<ReturnType<typeof mounted>>, standing: CallStanding = phone()) {
  const staged = await m.call('POST', '/v1/sign-in-rules/stages', { body: DRAFT, standing });
  should(staged.status).equal(201);
  return (staged.body as { stage: `srs_${string}` }).stage;
}

describe('reading the rules', () => {
  it('should list the rules to the owner, all or for one sign-in, and nothing for a sign-in with none', async () => {
    const m = await mounted();
    await approved(m.w, DRAFT);

    const all = await m.call('GET', '/v1/sign-in-rules');
    const one = await m.call('GET', '/v1/sign-in-rules', { query: { signIn: SUDO } });
    const other = await m.call('GET', '/v1/sign-in-rules', { query: { signIn: UNTAPPED } });

    should(all.status).equal(200);
    should((all.body as { rules: unknown[] }).rules).have.length(1);
    should((one.body as { rules: unknown[] }).rules).have.length(1);
    should((other.body as { rules: unknown[] }).rules).have.length(0);
  });

  it('should refuse a sign-in name that is not one, and a device denied the accounts', async () => {
    const m = await mounted();
    const bad = await m.call('GET', '/v1/sign-in-rules', { query: { signIn: 'github' } });
    const denied = await m.call('GET', '/v1/sign-in-rules', { standing: without('secrets') });
    should(bad).match({ status: 400, code: 'bad_request', body: 'name a sign-in as ?signIn=si_…' });
    should(denied).match({ status: 403, code: 'grant_not_granted' });
    should(denied.body).match({ error: /read the standing sign-in rules/u });
  });

  it('should answer whether a sign-in may have a rule, and refuse to guess which sign-in is meant', async () => {
    const m = await mounted();
    const ok = await m.call('GET', '/v1/sign-in-rules/eligibility', { query: { signIn: SUDO } });
    const missing = await m.call('GET', '/v1/sign-in-rules/eligibility');
    const denied = await m.call('GET', '/v1/sign-in-rules/eligibility', {
      query: { signIn: SUDO },
      standing: without('secrets'),
    });
    should(ok).match({ status: 200, body: { eligible: true } });
    should(missing).match({ status: 400, code: 'bad_request' });
    should(denied.status).equal(403);
  });
});

describe('staging a rule', () => {
  it('should hold the draft for its passkey and answer 201 with the stage, approving nothing', async () => {
    const m = await mounted();
    const staged = await m.call('POST', '/v1/sign-in-rules/stages', { body: DRAFT, standing: phone() });
    should(staged).match({ status: 201, body: { stage: /^srs_/u } });
    should((await m.call('GET', '/v1/sign-in-rules')).body).match({ rules: [] });
  });

  it('should demand the accounts and the page permission of whoever loosens what fills a page', async () => {
    const m = await mounted();
    for (const [denied, words] of [
      ['secrets', /read the accounts a standing rule names/u],
      ['browser', /approve a sign-in into a page in advance/u],
    ] as const) {
      const refused = await m.call('POST', '/v1/sign-in-rules/stages', { body: DRAFT, standing: without(denied) });
      should(refused).match({ status: 403, code: 'grant_not_granted' });
      should(refused.body).match({ error: words });
    }
    should(m.w.audits).have.length(0);
  });

  it('should refuse a body that is not a draft, and a sign-in the service says cannot have a rule', async () => {
    const m = await mounted();
    const bad = await m.call('POST', '/v1/sign-in-rules/stages', { body: { signIn: 'x' }, standing: phone() });
    const unknown = await m.call('POST', '/v1/sign-in-rules/stages', {
      body: { ...DRAFT, signIn: 'si_00000000000000ff' },
      standing: phone(),
    });
    should(bad).match({ status: 400, code: 'invalid_request' });
    should(unknown.status).be.within(400, 499);
    should(unknown.code).be.a.String();
  });
});

describe('a staged rule', () => {
  it('should read where it stands, and call a stage name this daemon never minted not waiting', async () => {
    const m = await mounted();
    const stage = await stagedBy(m);

    const view = await m.call('GET', stageRoute, { params: { stage }, standing: phone() });
    const forged = await m.call('GET', stageRoute, { params: { stage: 'srs_nope' } });
    const unknown = await m.call('GET', stageRoute, { params: { stage: `srs_${'f'.repeat(24)}` } });
    const denied = await m.call('GET', stageRoute, { params: { stage }, standing: without('secrets') });

    should(view).match({ status: 200, body: { state: 'waiting' } });
    should(forged).match({ status: 404, code: 'stage_not_found' });
    should(unknown.status).equal(404);
    should(denied).match({ status: 403, code: 'grant_not_granted' });
  });

  it('should drop a stage with no passkey', async () => {
    const m = await mounted();
    const stage = await stagedBy(m);
    const dropped = await m.call('DELETE', stageRoute, { params: { stage }, standing: phone() });
    const again = await m.call('DELETE', stageRoute, { params: { stage }, standing: phone() });
    should(dropped).match({ status: 200, body: { stage, dropped: true } });
    should(again.status).equal(404);
  });

  it('should show a stage the machine made in the app, and let a paired device take it for its own passkey', async () => {
    const m = await mounted();
    const stage = await stagedBy(m, machine());
    const confirm = '/v1/sign-in-rules/stages/:stage/confirm-in-app';
    const bind = '/v1/sign-in-rules/stages/:stage/bind';

    const confirmed = await m.call('POST', confirm, { params: { stage } });
    const bound = await m.call('POST', bind, { params: { stage }, standing: phone() });

    should(confirmed).match({ status: 201, body: { stage } });
    should(bound).match({ status: 201, body: { stage } });
    should(m.w.service.challengeOf(stage, DEVICE)).not.be.undefined();
  });

  it('should demand the same permissions to show or take a stage as to commit one', async () => {
    const m = await mounted();
    const stage = await stagedBy(m, machine());
    for (const route of ['confirm-in-app', 'bind']) {
      const refused = await m.call('POST', `/v1/sign-in-rules/stages/:stage/${route}`, {
        params: { stage },
        standing: without('browser'),
      });
      should(refused).match({ status: 403, code: 'grant_not_granted' });
    }
    should(m.w.service.challengeOf(stage, DEVICE)).be.undefined();
  });

  it('should refuse the machine taking a stage: only a paired device approves, with its passkey', async () => {
    const m = await mounted();
    const stage = await stagedBy(m, machine());
    const refused = await m.call('POST', '/v1/sign-in-rules/stages/:stage/bind', { params: { stage } });
    should(refused).match({ status: 403, code: 'forbidden' });
  });
});

describe('committing a rule', () => {
  const commit = '/v1/sign-in-rules/stages/:stage/commit';

  it('should answer the step-up demand naming the act when the kept proof is missing, the machine included', async () => {
    // One stage per world: a second stage of the same draft replaces the first.
    const device = await mounted();
    const stage = await stagedBy(device);
    const atTheMachine = await mounted();
    const machineStage = await stagedBy(atTheMachine, machine());

    const demanded = await device.call('POST', commit, { params: { stage }, standing: phone() });
    const atMachine = await atTheMachine.call('POST', commit, {
      params: { stage: machineStage },
      standing: machine(),
    });
    const m = device;

    for (const refused of [demanded, atMachine])
      should(refused).match({
        status: 403,
        code: STEP_UP_REQUIRED_CODE,
        body: { demand: { capability: 'secrets', axis: 'configure', act: 'approve-sign-in-rule' } },
      });
    should((await m.call('GET', '/v1/sign-in-rules')).body).match({ rules: [] });
  });

  it('should make the rule with the proof over this stage’s bytes', async () => {
    const m = await mounted();
    const stage = await stagedBy(m);
    const challenge = m.w.service.challengeOf(stage, DEVICE);
    if (challenge === undefined) throw new Error('no challenge for the device');
    const claims: string[] = [];

    const made = await m.call('POST', commit, {
      params: { stage },
      standing: phone({
        claimStoredProof: ((act: string, subject: string) => {
          claims.push(`${act}:${subject}`);
          return evidenceFor(challenge, DEVICE);
        }) as CallStanding['claimStoredProof'],
      }),
    });

    should(made).match({ status: 201, body: { signIn: SUDO } });
    should(claims).eql([`approve-sign-in-rule:${stage}`]);
    should((await m.call('GET', '/v1/sign-in-rules')).body).match({ rules: [{}] });
  });

  it('should refuse, claiming no proof, when the device may not reach a page or the accounts', async () => {
    const m = await mounted();
    const stage = await stagedBy(m);
    let claimed = 0;
    const claimStoredProof = (() => {
      claimed += 1;
      return undefined;
    }) as CallStanding['claimStoredProof'];

    const refused = await m.call('POST', commit, {
      params: { stage },
      standing: deviceWithout(['browser'], { claimStoredProof }, DEVICE),
    });

    should(refused).match({ status: 403, code: 'grant_not_granted' });
    should(claimed).equal(0);
  });

  it('should answer a proof for other bytes as the service’s own refusal, never as a made rule', async () => {
    const m = await mounted();
    const stage = await stagedBy(m);
    const refused = await m.call('POST', commit, {
      params: { stage },
      standing: phone({
        claimStoredProof: (() => evidenceFor(new Uint8Array(32), DEVICE)) as CallStanding['claimStoredProof'],
      }),
    });
    should(refused.status).be.within(400, 499);
    should(refused.status).not.equal(201);
    should((await m.call('GET', '/v1/sign-in-rules')).body).match({ rules: [] });
  });

  it('should find a stage that is gone, or could not be minted, not waiting', async () => {
    const m = await mounted();
    const stage = await stagedBy(m);
    await m.call('DELETE', stageRoute, { params: { stage }, standing: phone() });
    should((await m.call('POST', commit, { params: { stage }, standing: phone() })).status).equal(404);
    should(await m.call('POST', commit, { params: { stage: 'nope' }, standing: phone() })).match({
      status: 404,
      code: 'stage_not_found',
    });
  });
});

describe('narrowing and revoking', () => {
  async function withRule() {
    const m = await mounted();
    const { view } = await approved(m.w, DRAFT);
    return { m, id: view.id };
  }

  it('should narrow a rule with no passkey, and refuse anything that is not strictly narrower', async () => {
    const { m, id } = await withRule();
    const narrow = '/v1/sign-in-rules/:id/narrow';

    const narrowed = await m.call('POST', narrow, { params: { id }, body: { uses: 1 } });
    const widened = await m.call('POST', narrow, { params: { id }, body: { uses: 2 } });
    const empty = await m.call('POST', narrow, { params: { id }, body: {} });

    should(narrowed.status).equal(200);
    should(widened).match({ status: 400, code: 'bad_request' });
    should(empty).match({ status: 400, code: 'invalid_request' });
  });

  it('should refuse a rule name that is not one, and a device denied the accounts', async () => {
    const { m, id } = await withRule();
    const narrow = '/v1/sign-in-rules/:id/narrow';
    const bad = await m.call('POST', narrow, { params: { id: 'rule-1' }, body: { uses: 1 } });
    const denied = await m.call('POST', narrow, { params: { id }, body: { uses: 1 }, standing: without('secrets') });
    should(bad).match({ status: 400, code: 'bad_request', body: 'the rule in the path is not usable' });
    should(denied).match({ status: 403, code: 'grant_not_granted' });
  });

  it('should revoke one rule at a tap, and find it gone the second time', async () => {
    const { m, id } = await withRule();
    const revoked = await m.call('DELETE', ruleRoute, { params: { id } });
    const again = await m.call('DELETE', ruleRoute, { params: { id } });
    should(revoked).match({ status: 200, body: { id, revoked: true } });
    should(again.status).equal(404);
    should((await m.call('GET', '/v1/sign-in-rules')).body).match({ rules: [] });
  });

  it('should revoke every rule of one account, naming the account the way the path spells it', async () => {
    const { m } = await withRule();
    const route = '/v1/accounts/:id/sign-in-rules/revoke';

    const revoked = await m.call('POST', route, { params: { id: 'SUDO' } });
    const none = await m.call('POST', route, { params: { id: 'SUDO' } });
    const bad = await m.call('POST', route, { params: { id: 'not an account' } });
    const encoded = await m.call('POST', route, { params: { id: '%E0%A4%A' } });

    should(revoked).match({ status: 200, body: { account: 'SUDO', revoked: 1 } });
    should(none).match({ status: 200, body: { revoked: 0 } });
    should(bad).match({ status: 400, code: 'invalid_account_id' });
    should(encoded).match({ status: 400, code: 'invalid_account_id' });
  });
});

describe('who may use these routes', () => {
  it('should refuse a ferret every route that reads the owner first, in the owner-only words', async () => {
    const m = await mounted();
    const standing = ferretStanding('F1' as FerretId);
    const refused = await Promise.all([
      m.call('DELETE', ruleRoute, { params: { id: `sr_${'0'.repeat(24)}` }, standing }),
      m.call('DELETE', stageRoute, { params: { stage: `srs_${'0'.repeat(24)}` }, standing }),
      m.call('POST', '/v1/accounts/:id/sign-in-rules/revoke', { params: { id: 'GITHUB_WORK' }, standing }),
      m.call('POST', '/v1/sign-in-rules/stages', { body: DRAFT, standing }),
    ]);
    for (const answer of refused) should(answer).match({ status: 403, code: 'owner_only' });
    should(refused[0]?.body).containEql('makes, changes or reads standing rules');
  });

  it('should rethrow a failure that is no refusal of the service rather than dress it as one', async () => {
    const w = await rulesWorld();
    w.service.list = (() => {
      throw new TypeError('a bug, not a refusal');
    }) as never;
    const call = driverOf(signInRuleRoutes(w.service, async () => undefined));
    await should(call('GET', '/v1/sign-in-rules')).be.rejectedWith(TypeError);
  });

  it('should refuse a proof that is held by no device at all, as the service says', async () => {
    const m = await mounted({ passkeys: false });
    const refused = await m.call('POST', '/v1/sign-in-rules/stages', { body: DRAFT, standing: phone() });
    should(refused.status).equal(409);
    should(refused.code).be.a.String();
  });
});

describe('turning the switch on: POST /v1/accounts/:id/switch/stage (W1-12)', () => {
  const driven = async (prepare: (account: string) => Promise<void>) => {
    const base = listing();
    const w = await rulesWorld({
      listing: { ...base, signIns: base.signIns.filter(each => each.id === GITHUB || each.id === SUDO) },
    });
    const call = driverOf(signInRuleRoutes(w.service, prepare));
    return { w, call };
  };

  it('should prepare the account, then stage its one rule from the device that will approve it, approving nothing', async () => {
    const prepared: string[] = [];
    const { call } = await driven(async account => void prepared.push(account));
    const staged = await call('POST', '/v1/accounts/:id/switch/stage', {
      params: { id: 'GITHUB_WORK' },
      standing: phone(),
    });
    should(staged).match({ status: 201, body: { stage: /^srs_/u, fields: ['username', 'password'] } });
    should(prepared).eql(['GITHUB_WORK']);
    should((await call('GET', '/v1/sign-in-rules')).body).match({ rules: [] });
  });

  it('W1-19b stages codes only when the body chooses them and a seed exists, and refuses them with none (409 no-seed)', async () => {
    const { call } = await driven(async () => undefined);
    const refused = await call('POST', '/v1/accounts/:id/switch/stage', {
      params: { id: 'GITHUB_WORK' },
      standing: phone(),
      body: { codes: true },
    });
    should(refused).match({ status: 409, code: 'no-seed' });
    const bad = await call('POST', '/v1/accounts/:id/switch/stage', {
      params: { id: 'GITHUB_WORK' },
      standing: phone(),
      body: { codes: 'yes' },
    });
    should(bad).match({ status: 400 });
    const off = await call('POST', '/v1/accounts/:id/switch/stage', {
      params: { id: 'GITHUB_WORK' },
      standing: phone(),
      body: { codes: false },
    });
    should(off).match({ status: 201, body: { fields: ['username', 'password'] } });
  });

  it('W1-19b refuses a stage body that cannot be read (400 unreadable_body) and one that is not JSON (400 invalid_request)', async () => {
    const base = listing();
    const w = await rulesWorld({
      listing: { ...base, signIns: base.signIns.filter(each => each.id === GITHUB || each.id === SUDO) },
    });
    const stageRoute = signInRuleRoutes(w.service, async () => undefined).find(
      each => each.path === '/v1/accounts/:id/switch/stage',
    );
    if (stageRoute === undefined) throw new Error('no stage route');
    const unreadable = driverOf([
      {
        ...stageRoute,
        handle: async context =>
          await stageRoute.handle({
            ...context,
            request: {
              ...context.request,
              text: async () => {
                throw new Error('the socket closed');
              },
            },
          } as typeof context),
      },
    ]);
    const call = driverOf([stageRoute]);
    should(
      await unreadable('POST', '/v1/accounts/:id/switch/stage', { params: { id: 'GITHUB_WORK' }, standing: phone() }),
    ).match({ status: 400, code: 'unreadable_body' });
    should(
      await call('POST', '/v1/accounts/:id/switch/stage', {
        params: { id: 'GITHUB_WORK' },
        standing: phone(),
        raw: '{not json',
      }),
    ).match({ status: 400, code: 'invalid_request' });
  });

  it('W1-19b answers a successful "turn codes off" with the account and codes: false', async () => {
    const base = listing();
    const w = await rulesWorld({
      listing: {
        ...base,
        accounts: [account({ factors: [totpKey('tf_000000000001', T)] }), ...base.accounts.slice(1)],
        signIns: base.signIns.filter(each => each.id === GITHUB || each.id === SUDO),
      },
    });
    const call = driverOf(signInRuleRoutes(w.service, async () => undefined));
    const staged = await call('POST', '/v1/accounts/:id/switch/stage', {
      params: { id: 'GITHUB_WORK' },
      standing: phone(),
      body: { codes: true },
    });
    const stage = (staged.body as { stage: string }).stage;
    const challenge = w.service.challengeOf(stage as never, DEVICE);
    if (challenge === undefined) throw new Error('no challenge');
    await w.service.commit(deviceOwner(), stage as never, () => evidenceFor(challenge));
    const off = await call('DELETE', '/v1/accounts/:id/switch/codes', {
      params: { id: 'GITHUB_WORK' },
      standing: phone(),
    });
    should(off).match({ status: 200, body: { account: 'GITHUB_WORK', codes: false } });
  });

  it('W1-19b answers "turn codes off" with no rule as a plain 409, and needs the owner', async () => {
    const { call } = await driven(async () => undefined);
    const none = await call('DELETE', '/v1/accounts/:id/switch/codes', {
      params: { id: 'GITHUB_WORK' },
      standing: phone(),
    });
    should(none).match({ status: 409, code: 'no-rule' });
  });

  it('should answer a Never switch as a refusal that says what to change, and stage nothing', async () => {
    const { call } = await driven(async account => Promise.reject(new AccountSwitchIsNever(account)));
    const refused = await call('POST', '/v1/accounts/:id/switch/stage', {
      params: { id: 'GITHUB_WORK' },
      standing: phone(),
    });
    should(refused).match({ status: 409, code: 'switch_is_never' });
    should(String(refused.body)).containEql('change it to Ask first');
  });

  it('should let a failure that is not a Never switch pass through unanswered, so the host reports it', async () => {
    const { call } = await driven(async () => Promise.reject(new Error('the file is gone')));
    let thrown: unknown;
    await call('POST', '/v1/accounts/:id/switch/stage', { params: { id: 'GITHUB_WORK' }, standing: phone() }).catch(
      (error: unknown) => (thrown = error),
    );
    should(thrown).be.instanceOf(Error);
    should((thrown as Error).message).equal('the file is gone');
  });

  it('should let a service failure that is not a refusal pass through unanswered too', async () => {
    const base = listing();
    const w = await rulesWorld({
      listing: { ...base, signIns: base.signIns.filter(each => each.id === GITHUB || each.id === SUDO) },
    });
    const failing = Object.assign(w.service, {
      stageForAccount: async () => Promise.reject(new Error('the store is down')),
    });
    const call = driverOf(signInRuleRoutes(failing, async () => undefined));
    let thrown: unknown;
    await call('POST', '/v1/accounts/:id/switch/stage', { params: { id: 'GITHUB_WORK' }, standing: phone() }).catch(
      (error: unknown) => (thrown = error),
    );
    should((thrown as Error).message).equal('the store is down');
  });

  it('should demand the accounts and the page permission like any staging, and refuse an account name that is not one', async () => {
    const { call } = await driven(async () => undefined);
    for (const denied of ['secrets', 'browser'] as const) {
      const refused = await call('POST', '/v1/accounts/:id/switch/stage', {
        params: { id: 'GITHUB_WORK' },
        standing: without(denied),
      });
      should(refused).match({ status: 403, code: 'grant_not_granted' });
    }
    const bad = await call('POST', '/v1/accounts/:id/switch/stage', {
      params: { id: 'not an account' },
      standing: phone(),
    });
    should(bad).match({ status: 400, code: 'invalid_account_id' });
  });

  it('should say an account with no website sign-in has no switch to turn on', async () => {
    const { call } = await driven(async () => undefined);
    const refused = await call('POST', '/v1/accounts/:id/switch/stage', { params: { id: 'SUDO' }, standing: phone() });
    should(refused.status).equal(409);
  });
});

describe('a website sign-in has no standing rule of its own (W1-12b)', () => {
  const REFUSED = { status: 409, code: 'use_the_switch', body: /Use automatically/u };

  it('should refuse to stage a page rule, from any caller, and hold no stage for it', async () => {
    const m = await mounted();
    for (const standing of [phone(), machine()]) {
      const refused = await m.call('POST', '/v1/sign-in-rules/stages', { body: PAGE_DRAFT, standing });
      should(refused).match(REFUSED);
    }
    // Not even a replacement of a named rule or a ticked code gets a page stage.
    const widened = await m.call('POST', '/v1/sign-in-rules/stages', {
      body: { ...PAGE_DRAFT, totp: true, totpAcknowledged: true },
      standing: phone(),
    });
    should(widened).match(REFUSED);
    should((await m.call('GET', '/v1/sign-in-rules')).body).match({ stages: [] });
  });

  it('should answer a page sign-in not eligible, because of the switch, and a sudo sign-in as it was', async () => {
    const m = await mounted();
    const page = await m.call('GET', '/v1/sign-in-rules/eligibility', { query: { signIn: GITHUB } });
    const sudo = await m.call('GET', '/v1/sign-in-rules/eligibility', { query: { signIn: SUDO } });
    should(page).match({ status: 200, body: { signIn: GITHUB, eligible: false, because: 'use-switch' } });
    should(sudo).match({ status: 200, body: { eligible: true } });
  });

  it('should find a page rule not there to narrow or revoke by id, and leave it in force', async () => {
    const m = await mounted();
    const { view } = await approved(m.w, PAGE_DRAFT);
    const id = view.id;

    const narrowed = await m.call('POST', '/v1/sign-in-rules/:id/narrow', { params: { id }, body: { uses: 1 } });
    const revoked = await m.call('DELETE', ruleRoute, { params: { id } });

    should(narrowed).match({ status: 404, code: 'not_found' });
    should(revoked).match({ status: 404, code: 'not_found' });
    should((await m.call('GET', '/v1/sign-in-rules')).body).match({ rules: [{ id, status: 'active' }] });
  });

  it("should revoke an account's sudo rule and leave its page rule (the switch's) alone", async () => {
    const m = await mounted();
    await approved(m.w, PAGE_DRAFT);
    await approved(m.w, DRAFT);
    const route = '/v1/accounts/:id/sign-in-rules/revoke';

    const page = await m.call('POST', route, { params: { id: 'GITHUB_WORK' } });
    const sudo = await m.call('POST', route, { params: { id: 'SUDO' } });

    should(page).match({ status: 200, body: { revoked: 0 } });
    should(sudo).match({ status: 200, body: { revoked: 1 } });
    should((await m.call('GET', '/v1/sign-in-rules')).body).match({ rules: [{ signIn: GITHUB }] });
  });

  it('should mount no route that suggests, lists suggestions or makes a rule from a draft of a page', async () => {
    const m = await mounted();
    const routes = signInRuleRoutes(m.w.service, async () => undefined).map(each => `${each.method} ${each.path}`);
    should(routes.filter(each => each.includes('suggestion'))).eql([]);
    should(routes).containEql('POST /v1/accounts/:id/switch/stage');
    should(routes).containEql('DELETE /v1/accounts/:id/switch/codes');
  });
});

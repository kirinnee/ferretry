import { describe, expect, test } from 'bun:test';
import { AUDIT, CONFIGURE, CONFIGURE_PROMPTS_AS_USE, NARROW_CONFIGURE, SKIP_READ, USE } from '../../contract/index.ts';
import {
  CAPABILITY_NAMES,
  type CapabilityGrants,
  decideCapability,
  type GrantEvaluation,
  CAPABILITIES,
  STEP_UP_ACTS,
} from '@ferretry/core-gate/contract';
import manifest from '../../manifest.ts';

const routes = manifest.actions.routes;
const oneOf = (given: unknown, allowed: readonly unknown[]): boolean =>
  allowed.some(each => JSON.stringify(each) === JSON.stringify(given));

describe('accounts manifest', () => {
  test('the combined Git listing is a person-only secrets.use read, like the existing listings', () => {
    expect(routes.find(entry => entry.key === 'GET /v1/accounts/git-accounts')).toMatchObject({
      minimum: 'operator',
      caller: 'person',
      capability: USE.secrets,
      noStore: true,
      audit: SKIP_READ,
    });
  });
  test("declares today's account, rule, secure-copy and phone-approval routes, the two just-in-time grant routes, the two stopped-sign-in routes, the archive and unarchive routes, the password generator and history routes, the health route, the four copy-save routes, the SSH key grant and plan routes, the six password-change routes, the owner reveal and export routes, the four import routes and the registry-run route, the two docker sign-in routes, the two steps-kept routes, and the Git accounts view route", () => {
    expect(routes).toHaveLength(99);
  });
  test('owner reveal and export are person-only no-store reads under fleet configure, audited by their holders', () => {
    for (const key of ['POST /v1/accounts/:id/reveal', 'POST /v1/accounts/export']) {
      const read = routes.find(entry => entry.key === key);
      expect(read).toMatchObject({
        minimum: 'operator',
        caller: 'person',
        noStore: true,
        capability: { capability: CAPABILITIES.fleet, axis: 'configure', boundProof: true },
      });
      expect(read?.audit).toHaveProperty('skip');
    }
  });
  test('no route suggests a standing rule (W1-12b)', () => {
    expect(routes.some(entry => entry.key.includes('suggestion'))).toBe(false);
  });
  test("the just-in-time grant's yes needs secrets use and its own fresh passkey act; reading its cards never does (W1-9)", () => {
    const read = routes.find(entry => entry.key === 'GET /v1/sign-in-grants');
    const answer = routes.find(entry => entry.key === 'POST /v1/sign-in-grants/:ask/answer');
    expect(read?.capability).toEqual(USE.secrets);
    expect(read?.caller).toBe('person');
    expect(answer?.capability).toEqual({ ...USE.secrets, act: STEP_UP_ACTS.approveSignInGrant });
    expect(answer?.caller).toBe('person');
  });
  test('the removed saved-login routes and secret entry verbs are not declared (S84)', () => {
    expect(routes.some(entry => entry.key.includes('/v1/secrets/logins'))).toBe(false);
    expect(manifest.actions.cli.some(entry => entry.verb.startsWith('secret'))).toBe(false);
  });
  test('only the hint, the ssh plan and the registry-run route (W3-3a) are ferret routes; every other account route is a person on the operator minimum', () => {
    const ferretRoutes = routes.filter(entry => entry.caller === 'any').map(entry => entry.key);
    expect(ferretRoutes).toEqual(['POST /v1/ssh-plan', 'GET /v1/accounts/hint', 'POST /v1/account-run']);
    for (const entry of routes) expect(entry.minimum).toBe('operator');
  });
  test('I178 login routes need secrets use to list and secrets configure to change, and each change is a kept secrets.changed', () => {
    const login = routes.filter(
      entry =>
        entry.key.includes(' /v1/accounts') &&
        entry.key !== 'POST /v1/accounts/:id/reveal' &&
        entry.key !== 'POST /v1/accounts/export' &&
        !entry.key.includes('/sign-in-rules/') &&
        !entry.key.includes('/switch/stage') &&
        !entry.key.includes('/switch/codes'),
    );
    expect(login.length).toBeGreaterThan(20);
    const list = login.find(entry => entry.key === 'GET /v1/accounts');
    expect(list?.capability).toEqual(USE.secrets);
    for (const entry of login) {
      if (entry.key.startsWith('GET ')) {
        // A read: never recorded as a change, never below secrets use (a stage read is the owner's configure).
        expect(oneOf(entry.capability, [USE.secrets, CONFIGURE.secrets])).toBe(true);
        expect(entry.audit).toEqual(SKIP_READ);
      } else {
        // A change: secrets configure (the default's line may narrow), and a kept secrets.changed record.
        expect(
          oneOf(entry.capability, [CONFIGURE.secrets, NARROW_CONFIGURE.secrets, CONFIGURE_PROMPTS_AS_USE.secrets]),
        ).toBe(true);
        expect(entry.audit).toEqual({ record: AUDIT.secretsChanged });
      }
    }
  });
  test('lists the agent tools (account_hint, sign_in, the four secure-copy tools and the asking tool), none showing a value', () => {
    expect(manifest.actions.agentTools.map(entry => entry.name)).toEqual([
      'account_hint',
      'sign_in',
      'change_password',
      'secure_copy',
      'secure_list',
      'secure_discard',
      'secure_paste',
      'account_propose',
    ]);
    for (const entry of manifest.actions.agentTools) expect(entry.guard).not.toBe('secrets');
  });
  test('needs the Vault, its sealed documents and Asks, and takes the phone-approval, secure-copy, saved-login, copy-accounts, three step-up stage hooks and launch parts (no ask source: v2 asks have none)', () => {
    expect(Object.keys(manifest.needs ?? {}).sort()).toEqual(['asks', 'gate', 'sealed', 'vault']);
    expect(manifest.hooks.takes.map(take => `${take.hook.name}:${'key' in take ? take.key : ''}`)).toEqual([
      'redaction.sources:source',
      'input.phone-approval:phone',
      'input.secure-copy:copy',
      'input.saved:saved',
      'secrets.clone-parts:accounts',
      'step-up.stages:add-2fa-key',
      'step-up.stages:approve-sign-in-rule',
      'step-up.stages:approve-paste-rule',
      'launch.parts:',
    ]);
  });
});

describe('accounts manifest: where each account lives (G4 U8)', () => {
  test('the graph is read with secrets use and forgotten with secrets configure, by a person only, and no value is its answer', () => {
    const read = routes.find(route => route.key === 'GET /v1/accounts/identity-links');
    expect(read).toMatchObject({ minimum: 'operator', caller: 'person', capability: USE.secrets, audit: SKIP_READ });
    const again = routes.find(
      route => route.key === 'POST /v1/accounts/sign-ins/:signIn/identity-links/:identity/link-again',
    );
    expect(again).toMatchObject({
      minimum: 'operator',
      caller: 'person',
      capability: CONFIGURE.secrets,
      audit: { record: AUDIT.secretsChanged },
    });
    const forget = routes.find(route => route.key === 'DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity');
    expect(forget).toMatchObject({
      minimum: 'operator',
      caller: 'person',
      capability: CONFIGURE.secrets,
      audit: { record: AUDIT.secretsChanged },
    });
  });

  test('W4-1a making a password asks a passkey only where a plain use would: a paired owner device with per-act confirmation off is not refused, one with it on still is (rule: promptsAsUse, capability-rule.ts)', () => {
    const generate = routes.find(entry => entry.key === 'POST /v1/accounts/:id/password/generate');
    const demand = generate?.capability;
    if (demand === undefined) throw new Error('the generate route declares no capability');
    expect(demand.axis).toBe('configure');
    const all = Object.fromEntries(
      CAPABILITY_NAMES.map(name => [name, { use: true, configure: true }]),
    ) as CapabilityGrants;
    const device = (useAsksStepUp: boolean, configure = true): GrantEvaluation => ({
      grants: all,
      governed: true,
      hostLocal: false,
      stepUp: false, // the device holds NO proof
      useAsksStepUp,
      device: { ...all, secrets: { use: true, configure } } as CapabilityGrants,
    });
    expect(decideCapability(demand, device(false)).allowed).toBe(true);
    expect(decideCapability(demand, device(true))).toEqual({ allowed: false, refusal: 'step-up-required' });
    // The grant itself is never waived: a device without secrets.configure is refused, whatever it prompts.
    expect(decideCapability(demand, device(false, false))).toEqual({ allowed: false, refusal: 'device-not-granted' });
    // A plain configure of the same capability still asks, as before.
    expect(decideCapability(CONFIGURE.secrets, device(false))).toEqual({ allowed: false, refusal: 'step-up-required' });
  });
});

describe('the docker sign-in routes', () => {
  test('are a person’s only: the read is a secrets use, the write a narrowing configure audited as a secrets change', () => {
    const read = routes.find(entry => entry.key === 'GET /v1/accounts/docker-sign-in');
    const write = routes.find(entry => entry.key === 'PUT /v1/accounts/docker-sign-in');
    expect(read).toMatchObject({ minimum: 'operator', caller: 'person', noStore: true });
    expect(write).toMatchObject({ minimum: 'operator', caller: 'person', noStore: true });
    expect(read?.audit).toHaveProperty('skip');
    expect(write?.audit).toHaveProperty('record');
  });
  test('turning it on is a loosening of accounts.yaml, turning it off is not', () => {
    const file = (
      manifest.data as { config?: readonly { file: string; loosens?: (a: object, b: object) => readonly string[] }[] }
    ).config?.find(entry => entry.file === 'accounts.yaml');
    expect(file?.loosens?.({}, { dockerSignIn: true })).toHaveLength(1);
    expect(file?.loosens?.({ dockerSignIn: true }, { dockerSignIn: false })).toEqual([]);
  });
});

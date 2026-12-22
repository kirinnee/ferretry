import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import {
  ferretStanding,
  ownerStanding,
  ownerStandingWithPasskey,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import {
  agentControlRefusal,
  ApiError,
  type ApiRequest,
  type ApiResponse,
  type CallContext,
  type CallStanding,
  type FerretId,
} from '@ferretry/kernel/contract';
import { device, ferret, owner, testArrival, testHost } from '@ferretry/kernel/testing';
import should from 'should';
import {
  addTwoFactorKeySubject,
  type IdentityLink,
  padInputValue,
  TotpParametersSchema,
} from '../../../contract/routes/index.ts';
import { AccountsPort } from '../../../contract/index.ts';
import { accountDefaultsDifferences } from '../../../contract/defaults-differences.ts';
import accounts from '../../../daemon/index.ts';
import { accountRoutes } from '../../../daemon/routes/accounts.ts';
import { totpCode, TwoFactorSeedStages } from './lib.ts';
import { CountingSealed, daemonOver, FakeSecretCipher, MemoryLoginIndex, SEED } from './support.ts';

/**
 * The `/v1/accounts` routes of half a (today's `runtime/mounts/accounts-routes`, `factor-seed-routes` and
 * `account-defaults` tests, the parts that run without the Vault's sealed store). The real half is driven through the
 * kernel's test host; the seed commit, which needs a sealed store the Vault does not offer yet, is driven on the route
 * table directly with Gate's test standings.
 */

const host = async (uses?: Readonly<Record<string, unknown>>, gate?: StandInAdmission) =>
  await testHost({
    plugins: [accounts],
    ...(uses === undefined ? {} : { uses }),
    ...(gate === undefined ? {} : { gate }),
    fakes: {
      gate: { audit: async () => undefined },
      vault: new FakeVault(),
      asks: new StubAsksV2Store().view('accounts'),
      sealed: new FakeSealedDocuments(),
    },
  });

const F1 = 'F1' as FerretId;

describe('the account routes through the kernel', () => {
  it('S77 I176 should refuse every ferret write before the body is read, writing nothing', async () => {
    const h = await host();
    for (const [method, path] of [
      ['PUT', '/v1/accounts/GITHUB'],
      ['POST', '/v1/accounts/GITHUB/sign-ins'],
      ['POST', '/v1/accounts/GITHUB/factors'],
      ['DELETE', '/v1/accounts/GITHUB'],
      ['POST', '/v1/accounts/GITHUB/password/generate'],
    ] as const) {
      const refused = await h.request(method, path, { body: 'not json at all', as: ferret('F1') });
      should(refused.status).equal(403);
    }
    should(h.state('accounts').files.size).equal(0);
  });

  it('W4-1a should make a password for the owner, answer only its length, keep the old in history, and refuse a ferret', async () => {
    const h = await host();
    await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub', password: 'the-old-one-UNIQUE' } });
    const refused = await h.request('POST', '/v1/accounts/GITHUB/password/generate', {
      body: { style: 'random' },
      as: ferret('F1'),
    });
    should(refused.status).equal(403);
    const made = await h.request('POST', '/v1/accounts/GITHUB/password/generate', {
      body: { style: 'words', separator: '.' },
    });
    should(made.status).equal(200);
    const answer = made.json<{ length: number; style: string; keptOld: boolean }>();
    should(answer).have.properties({ style: 'words', keptOld: true });
    should(Object.keys(answer).sort()).eql(['account', 'keptOld', 'length', 'ruleApplied', 'style']);
    const listed = await h.request('GET', '/v1/accounts');
    should(listed.json<{ accounts: { history?: { kept: number } }[] }>().accounts[0]?.history?.kept).equal(1);
    const view = await h.request('GET', '/v1/accounts/GITHUB/history');
    should(view.status).equal(200);
    should(view.json<{ passwords: unknown[]; uses: unknown[] }>()).have.properties({ uses: [] });
    should((await h.request('GET', '/v1/accounts/GITHUB/history', { as: ferret('F1') })).status).equal(403);
    should((await h.request('GET', '/v1/accounts/NOPE/history')).status).equal(404);
    should(
      (
        await h.request('POST', '/v1/accounts/GITHUB/password/generate', {
          body: { style: 'pin', rules: 'allowed: lower' },
        })
      ).status,
    ).equal(409);
    for (const text of [made.json(), listed.json(), view.json()])
      should(JSON.stringify(text)).not.containEql('the-old-one-UNIQUE');
  });

  it('S78 S134 I126 should list which fields exist and never a value, and say ready', async () => {
    const h = await host();
    should(
      (await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub', username: 'kirin' } })).status,
    ).equal(200);
    const added = await h.request('POST', '/v1/accounts/GITHUB/sign-ins', {
      body: { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } },
    });
    should(added.status).equal(200);
    const listed = await h.request('GET', '/v1/accounts');
    should(listed.status).equal(200);
    const body = listed.json<{ health: string; accounts: { id: string; fields: unknown }[]; signIns: unknown[] }>();
    should(body.health).equal('ready');
    should(body.accounts.map(account => account.id)).eql(['GITHUB']);
    should(body.accounts[0]?.fields).eql({ password: false });
    should(body.signIns).have.length(1);
  });

  it('W3-1 should store a kind with its fields over the wire, list them without a sealed value, and keep them out of a hint', async () => {
    const h = await host();
    const put = await h.request('PUT', '/v1/accounts/OPENAI', {
      body: {
        label: 'OpenAI work',
        username: 'me',
        extras: [
          { label: 'Org', value: 'acme-org', sealed: false },
          { label: 'API key', value: 'sk-secret-wire-value', sealed: true },
        ],
        recoveryCodes: ['wire-code-1', 'wire-code-2'],
      },
    });
    should(put.status).equal(200);
    await h.request('POST', '/v1/accounts/OPENAI/sign-ins', {
      body: { place: { kind: 'site', domains: ['openai.com'], match: ['openai.com'] } },
    });
    const listed = await h.request('GET', '/v1/accounts');
    should(listed.body).not.containEql('sk-secret-wire-value');
    should(listed.body).not.containEql('wire-code-1');
    const [account] = listed.json<{ accounts: { kind: string; recoveryCodes: unknown; extras: unknown[] }[] }>()
      .accounts;
    should(account?.kind).equal('login');
    should(account?.recoveryCodes).eql({ total: 2, left: 2 });
    should(account?.extras).have.length(2);
    should(h.state('accounts').files.size).be.above(0);
    const hint = await h.request('GET', '/v1/accounts/hint', { query: { site: 'openai.com' }, as: ferret('F1') });
    should(hint.status).equal(200);
    should(hint.body).not.match(/acme-org|extras|recoveryCodes|"kind":"login"|note/u);
    // A body that says a field is both plain and sealed, or a code twice, never reaches the store.
    should(
      (await h.request('PUT', '/v1/accounts/OPENAI', { body: { extras: [{ label: 'x', sealed: true }] } })).status,
    ).equal(400);
  });

  it('W3-1 should persist the owner’s explicit kind and keep the password when it changes', async () => {
    const h = await host();
    should(
      (
        await h.request('PUT', '/v1/accounts/TOKEN', {
          body: { label: 'Token', password: 'a-lone-token-value', kind: 'api-key' },
        })
      ).status,
    ).equal(200);
    const file = accounts.manifest.data.state.find(each => each.name === 'accounts');
    if (file === undefined) throw new Error('no accounts state file');
    const stored = JSON.parse(h.state('accounts').files.get(file.path) ?? '{}') as {
      accounts: Record<string, Record<string, unknown>>;
    };
    should(stored.accounts.TOKEN?.kind).equal('api-key');
    const kindOf = async () =>
      (await h.request('GET', '/v1/accounts')).json<{ accounts: { kind: string; fields: { password: boolean } }[] }>()
        .accounts[0];
    should((await kindOf())?.kind).equal('api-key');
    should((await h.request('PUT', '/v1/accounts/TOKEN', { body: { kind: 'login' } })).status).equal(200);
    should((await kindOf())?.kind).equal('login');
    should((await kindOf())?.fields.password).equal(true);
  });

  it('S70 S134 should answer a damaged store as damaged, never as an empty list', async () => {
    const h = await host();
    const file = accounts.manifest.data.state.find(each => each.name === 'accounts');
    if (file === undefined) throw new Error('no accounts state file');
    h.state('accounts').plant(file, '{ this is not json');
    const listed = (await h.request('GET', '/v1/accounts')).json<{ health: string; diagnosis?: string }>();
    should(listed.health).equal('damaged');
    should(listed.diagnosis).be.a.String();
  });

  it('S13 I131 should give a ferret the hint for a site, and never which fields an account holds', async () => {
    const h = await host();
    await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub', username: 'kirin' } });
    await h.request('POST', '/v1/accounts/GITHUB/sign-ins', {
      body: { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } },
    });
    // `operator` admits a ferret (today's `meetsMinimum`): the hint is a ferret's read.
    const hint = await h.request('GET', '/v1/accounts/hint', {
      query: { site: 'https://github.com/login' },
      as: ferret('F1'),
    });
    should(hint.status).equal(200);
    should(hint.body).not.match(/"fields"|"seals?"|"totp"|"params"|"recipe"|"proposals"|"factors"/u);
    should(hint.json<{ site: string; hints: unknown[] }>()).match({ site: 'github.com' });
    const tool = await h.tool('account_hint', { site: 'github.com' }, { as: ferret('F1') });
    should(tool.isError ?? false).be.false();
    should(tool.text).containEql('(GITHUB)');
    should(tool.text).not.match(/seal|totp|recipe:/iu);
    // A page by name needs Browsers' page address, which its port does not carry yet: refused in words.
    should((await h.tool('account_hint', { name: 'app' }, { as: ferret('F1') })).isError).be.true();
  });

  it('S13 I131 should read a page by name for its address, from the pages the calling ferret holds', async () => {
    // Browsers' gated read: the address of a page the calling ferret holds, in ITS own listing only.
    const pageAddressOf = async (ferretId: string, name: string) =>
      ferretId === 'F1' && name === 'app' ? 'https://github.com' : undefined;
    // Gate's stand-in carries the ferret's credential, as the real Gate does (the kernel's carries only the caller).
    let who: 'owner' | FerretId = 'owner';
    const gate = new StandInAdmission(() => (who === 'owner' ? ownerStanding() : ferretStanding(who)));
    const h = await host({ browsers: { state: async () => ({}), pagesOf: async () => [], pageAddressOf } }, gate);
    await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub', username: 'kirin' } });
    await h.request('POST', '/v1/accounts/GITHUB/sign-ins', {
      body: { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } },
    });
    who = 'F1' as FerretId;
    const byName = await h.tool('account_hint', { name: 'app' }, { as: ferret('F1') });
    should(byName.isError ?? false).be.false();
    should(byName.text).containEql('(GITHUB)');
    // A page with no address, and another ferret's page, are refused in the same words as no page at all.
    should((await h.tool('account_hint', { name: 'bare' }, { as: ferret('F1') })).isError).be.true();
    who = 'F2' as FerretId;
    should((await h.tool('account_hint', { name: 'app' }, { as: ferret('F2') })).isError).be.true();
  });

  it('S13 I131 should pass Browsers’ own refusal through account_hint while the Browsers switch is off, and ask nothing else', async () => {
    const refusal = agentControlRefusal('browser');
    let sitesRead = 0;
    // Gate's stand-in carries the ferret's credential, as the real Gate does.
    let who: 'owner' | FerretId = 'owner';
    const gate = new StandInAdmission(() => (who === 'owner' ? ownerStanding() : ferretStanding(who)));
    const h = await host(
      {
        browsers: {
          state: async () => ({}),
          // `pagesOf` carries ids and names only, so a refusing Browsers leaves nothing to read an address from.
          pagesOf: async () => [{ id: 'p1', name: 'app' }],
          pageAddressOf: async () => {
            sitesRead += 1;
            throw new ApiError(403, refusal, 'forbidden');
          },
        },
      },
      gate,
    );
    await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub', username: 'kirin' } });
    await h.request('POST', '/v1/accounts/GITHUB/sign-ins', {
      body: { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } },
    });

    who = F1;
    const refused = await h.tool('account_hint', { name: 'app' }, { as: ferret('F1') });

    should(refused.isError).be.true();
    should(refused.text).equal(refusal);
    should(refused.text).not.containEql('GITHUB');
    should(sitesRead).equal(1);
    // A site the ferret names itself needs no page, so no Browsers read and no refusal.
    const named = await h.tool('account_hint', { site: 'github.com' }, { as: ferret('F1') });
    should(named.isError ?? false).be.false();
    should(sitesRead).equal(1);
  });

  it('S80 should refuse a ferret choosing a default before the body, and a line no sign-in could use', async () => {
    const h = await host();
    const refused = await h.request('PUT', '/v1/accounts/defaults', { body: 'nonsense', as: ferret('F1') });
    should(refused.status).equal(403);
    should(refused.json<{ code: string }>().code).equal('owner_only');
    // The owner's line asks a passkey of every caller first (owner ruling 2026-12-17): this owner holds one.
    const owner = await host(undefined, new StandInAdmission(() => ownerStandingWithPasskey()));
    await owner.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub' } });
    const unusable = await owner.request('PUT', '/v1/accounts/defaults', {
      body: { scope: 'sites', key: 'github.com', account: 'GITHUB' },
    });
    should(unusable.status).equal(409);
    should(unusable.json<{ code: string }>().code).equal('no_sign_in_here');
  });

  it('S81 S79 should write the owner’s line through the kernel, take it away again, and move it with a rename', async () => {
    const gate = Object.assign(new StandInAdmission(() => ownerStandingWithPasskey()), {
      judgeConfigWrite: () => 'apply' as const,
    });
    const h = await host(undefined, gate);
    await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub' } });
    await h.request('POST', '/v1/accounts/GITHUB/sign-ins', {
      body: { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } },
    });
    const set = await h.request('PUT', '/v1/accounts/defaults', {
      body: { scope: 'sites', key: 'github.com', account: 'GITHUB' },
    });
    should(set.status).equal(200);
    should(set.json<{ defaults: unknown }>().defaults).eql({ sites: { 'github.com': 'GITHUB' } });
    should((await h.request('POST', '/v1/accounts/GITHUB/rename', { body: { to: 'GITHUB_HOME' } })).status).equal(200);
    const moved = await h.request('PUT', '/v1/accounts/defaults', {
      body: { scope: 'sites', key: 'gitlab.com', account: null },
    });
    should(moved.json<{ defaults: unknown }>().defaults).eql({ sites: { 'github.com': 'GITHUB_HOME' } });
    const removed = await h.request('PUT', '/v1/accounts/defaults', {
      body: { scope: 'sites', key: 'github.com', account: null },
    });
    should(removed.status).equal(200);
    should(removed.json<{ defaults: { sites?: unknown } }>().defaults.sites ?? {}).eql({});
  });

  describe('W0-9 round 2: removals and repoints never reach Gate’s judge', () => {
    /**
     * The judge applies only while the owner, holding a passkey, ADDS a line, and HOLDS anything else it is asked about
     * (as Gate's rule holds an accounts.yaml write no route claimed a proof for). The owner at the machine has no
     * passkey, so a removal, a delete or a rename only passes if the write is never judged as a loosening.
     */
    const realJudge = async () => {
      let passkey = true;
      const gate = Object.assign(new StandInAdmission(() => (passkey ? ownerStandingWithPasskey() : ownerStanding())), {
        judgeConfigWrite: () => (passkey ? ('apply' as const) : ('hold' as const)),
      });
      const h = await host(undefined, gate);
      await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub' } });
      await h.request('POST', '/v1/accounts/GITHUB/sign-ins', {
        body: { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } },
      });
      const set = await h.request('PUT', '/v1/accounts/defaults', {
        body: { scope: 'sites', key: 'github.com', account: 'GITHUB' },
      });
      should(set.status).equal(200);
      passkey = false;
      const lines = async () =>
        (
          await h.request('PUT', '/v1/accounts/defaults', { body: { scope: 'sites', key: 'x.invalid', account: null } })
        ).json<{ defaults: { sites?: unknown } }>().defaults.sites ?? {};
      return { h, lines };
    };

    it('should apply a removal at the machine with no passkey, and leave nothing in effect', async () => {
      const { h, lines } = await realJudge();
      const removed = await h.request('PUT', '/v1/accounts/defaults', {
        body: { scope: 'sites', key: 'github.com', account: null },
      });
      should(removed.status).equal(200);
      should(await lines()).eql({});
    });

    it('should remove the line from the version in effect when the account is deleted', async () => {
      const { h, lines } = await realJudge();
      should((await h.request('DELETE', '/v1/accounts/GITHUB')).status).equal(200);
      should(await lines()).eql({});
    });

    it('should keep the line, on the new handle and with no proof, when the account is renamed', async () => {
      const { h, lines } = await realJudge();
      should((await h.request('POST', '/v1/accounts/GITHUB/rename', { body: { to: 'GITHUB_HOME' } })).status).equal(
        200,
      );
      should(await lines()).eql({ 'github.com': 'GITHUB_HOME' });
    });

    it('should still count a default ADDED or CHANGED as a loosening, and a removal as none', () => {
      const added = accountDefaultsDifferences({}, { sites: { 'github.com': 'GITHUB' } }, 'added-or-changed');
      const changed = accountDefaultsDifferences(
        { sites: { 'github.com': 'GITHUB' } },
        { sites: { 'github.com': 'OTHER' } },
        'added-or-changed',
      );
      const removed = accountDefaultsDifferences({ sites: { 'github.com': 'GITHUB' } }, {}, 'added-or-changed');
      should(removed).eql([]);
      should(added).have.length(1);
      should(changed).have.length(1);
    });
  });

  it('S92 should refuse a seed while no device holds a passkey, and answer every agent tool as built, the asking tools saying what is wrong with a call', async () => {
    const h = await host(
      undefined,
      new StandInAdmission(request =>
        request.arrival.kind === 'local' && request.arrival.privileged ? ferretStanding(F1) : ownerStanding(),
      ),
    );
    await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub' } });
    const seed = await h.request('POST', '/v1/accounts/GITHUB/factors/seed', {
      body: { padded: padInputValue(SEED), totpAcknowledged: true },
    });
    should(seed.status).equal(409);
    should(seed.json<{ code: string }>().code).equal('passkey_required');
    should((await h.request('GET', '/v1/accounts/look-alike')).json()).match({ v: 1, groups: [] });
    // The secure-copy tools are built (a ferret with no copies is told so), and so is the asking tool.
    should(await h.tool('secure_list', {}, { as: ferret('F1') })).match({ text: 'This session holds no copies.' });
  });

  it('S99 should add, relabel and remove a 2FA key with no value and no passkey', async () => {
    const h = await host();
    await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub' } });
    const added = await h.request('POST', '/v1/accounts/GITHUB/factors', { body: { kind: 'sms', label: 'Phone' } });
    should(added.status).equal(201);
    const factor = added.json<{ id: string }>().id;
    should(
      (await h.request('PATCH', `/v1/accounts/GITHUB/factors/${factor}`, { body: { label: 'Work phone' } })).status,
    ).equal(200);
    should((await h.request('DELETE', `/v1/accounts/GITHUB/factors/${factor}`, { as: device('phone') })).status).equal(
      200,
    );
  });

  it('should answer the accounts port by place, never with a value', async () => {
    const h = await host();
    await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub' } });
    await h.request('POST', '/v1/accounts/GITHUB/sign-ins', {
      body: { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } },
    });
    const port = h.provided(AccountsPort);
    should((await port.signInsFor('github.com')).map(signIn => signIn.account)).eql(['GITHUB']);
    should(await port.signInsFor('gitlab.com')).eql([]);
  });
});

// ─── the seed commit, on the route table ──────────────────────────────────────────────────────────────────────────

const request = (method: string, path: string, body?: unknown): ApiRequest => ({
  method,
  path,
  query: new Map(),
  headers: new Map(),
  arrival: testArrival(owner()),
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

async function seedWorld(passkeys = true) {
  const index = new MemoryLoginIndex();
  const sealed = new CountingSealed();
  const { directory, vault } = daemonOver(index, sealed);
  await directory.putAccount('GITHUB', { label: 'GitHub' });
  const seeds = new TwoFactorSeedStages({
    accounts: directory,
    cipher: new FakeSecretCipher(),
    clock: { nowMs: () => 0 },
    anyPasskey: async () => passkeys,
    hostName: 'kirin-box',
  });
  const routes = accountRoutes({ accounts: directory, seeds, lookAlike: vault });
  const call = async (
    key: keyof typeof routes,
    path: string,
    params: Record<string, string>,
    standing = ownerStanding(),
    body?: unknown,
  ): Promise<ApiResponse> =>
    await routes[key]({
      request: request(key.split(' ')[0] ?? 'GET', path, body),
      params: new Map(Object.entries(params)),
      ...standing,
    } as CallContext);
  const stage = async (): Promise<`st_${string}`> => {
    const staged = await call('POST /v1/accounts/:id/factors/seed', '', { id: 'GITHUB' }, ownerStanding(), {
      padded: padInputValue(SEED),
      totpAcknowledged: true,
    });
    should(staged.status).equal(201);
    return (JSON.parse(String(staged.body)) as { stage: `st_${string}` }).stage;
  };
  return { directory, seeds, call, stage, index };
}

const bodyOf = (response: ApiResponse): { code?: string; demand?: { act?: string } } =>
  JSON.parse(String(response.body)) as { code?: string; demand?: { act?: string } };

describe('saving a 2FA seed', () => {
  it('S88 S91 I193 should ask the machine’s own token for a passkey too: nothing stands in for the proof', async () => {
    const w = await seedWorld();
    const stage = await w.stage();
    const refused = await w.call('POST /v1/accounts/:id/factors/seed/:stage/commit', '', { id: 'GITHUB', stage });
    should(refused.status).equal(403);
    should(bodyOf(refused)).match({ code: STEP_UP_REQUIRED_CODE, demand: { act: 'add-2fa-key' } });
    should((await w.directory.list()).accounts[0]?.factors ?? []).have.length(0);
  });

  it('S90 should save only with a proof bound to this account and this stage, once', async () => {
    const w = await seedWorld();
    const stage = await w.stage();
    const key = w.index.accounts.accounts.GITHUB?.key ?? '';
    const subject = addTwoFactorKeySubject(key, stage);
    const claimed: string[] = [];
    const proving = {
      ...ownerStanding(),
      claimFreshStepUp: ((act: string, given: string) => {
        claimed.push(`${act}:${given}`);
        return act === 'add-2fa-key' && given === subject;
      }) as ReturnType<typeof ownerStanding>['claimFreshStepUp'],
    };
    const saved = await w.call(
      'POST /v1/accounts/:id/factors/seed/:stage/commit',
      '',
      { id: 'GITHUB', stage },
      proving,
    );
    should(saved.status).equal(200);
    should(claimed).eql([`add-2fa-key:${subject}`]);
    should(String(saved.body)).not.containEql(SEED);
    // Used once: the stage is no longer waiting.
    const again = await w
      .call('POST /v1/accounts/:id/factors/seed/:stage/commit', '', { id: 'GITHUB', stage }, proving)
      .catch((error: unknown) => error as { status: number });
    should(again).match({ status: 404 });
  });

  it('S92 should refuse to stage a seed when no device holds a passkey', async () => {
    const w = await seedWorld(false);
    const refused = await w
      .call('POST /v1/accounts/:id/factors/seed', '', { id: 'GITHUB' }, ownerStanding(), {
        padded: padInputValue(SEED),
        totpAcknowledged: true,
      })
      .catch((error: unknown) => error as { status: number; code: string });
    should(refused).match({ status: 409, code: 'passkey_required' });
  });

  it('S96 S98 should refuse a ferret every stage route, and never answer the seed', async () => {
    const w = await seedWorld();
    const stage = await w.stage();
    const ferretCall = ferretStanding(F1);
    for (const key of [
      'GET /v1/accounts/seed-stages/:stage',
      'POST /v1/accounts/:id/factors/seed/:stage/commit',
      'DELETE /v1/accounts/:id/factors/seed/:stage',
    ] as const) {
      const refused = await w
        .call(key, '', { id: 'GITHUB', stage }, ferretCall)
        .catch((error: unknown) => error as { status: number });
      should(refused).match({ status: 403 });
    }
    const view = await w.call('GET /v1/accounts/seed-stages/:stage', '', { stage });
    should(String(view.body)).not.containEql(SEED);
  });

  it('S91 should take no other proof for a seed save: not the machine, an unlock, another act’s or another stage’s proof', async () => {
    const w = await seedWorld();
    const stage = await w.stage();
    const other = await w.stage();
    const key = w.index.accounts.accounts.GITHUB?.key ?? '';
    const claimed: string[] = [];
    const standing = (allows: (act: string, subject: string) => boolean): CallStanding => ({
      ...ownerStanding(),
      // An unlocked, step-up-window caller: everything that is NOT the proof for this one save.
      presentation: { ...ownerStanding().presentation, stepUp: true } as CallStanding['presentation'],
      claimFreshStepUp: ((act: string, subject: string) => {
        claimed.push(act);
        return allows(act, subject);
      }) as ReturnType<typeof ownerStanding>['claimFreshStepUp'],
    });
    const commit = async (id: string, given: CallStanding) =>
      await w.call('POST /v1/accounts/:id/factors/seed/:stage/commit', '', { id: 'GITHUB', stage: id }, given);
    // Direction one: the machine's own token, an unlock/window, another act's proof and another stage's proof all fail.
    for (const given of [
      ownerStanding(),
      standing(() => false),
      standing(act => act !== 'add-2fa-key'),
      standing((_act, subject) => subject === addTwoFactorKeySubject(key, other)),
    ]) {
      const refused = await commit(stage, given);
      should(refused.status).equal(403);
      should(bodyOf(refused)).match({ code: STEP_UP_REQUIRED_CODE, demand: { act: 'add-2fa-key' } });
    }
    should((await w.directory.list()).accounts[0]?.factors ?? []).have.length(0);
    // Direction two: the proof for this exact save saves it, and the only act ever claimed is the seed's own.
    claimed.length = 0;
    const saved = await commit(
      stage,
      standing((act, subject) => act === 'add-2fa-key' && subject === addTwoFactorKeySubject(key, stage)),
    );
    should(saved.status).equal(200);
    should(new Set(claimed)).eql(new Set(['add-2fa-key']));
  });

  it('S98 should return no seed, and no code made from it, from any route that touches it', async () => {
    const w = await seedWorld();
    const stage = await w.stage();
    const key = w.index.accounts.accounts.GITHUB?.key ?? '';
    const proving = {
      ...ownerStanding(),
      claimFreshStepUp: ((act: string, given: string) =>
        act === 'add-2fa-key' && given === addTwoFactorKeySubject(key, stage)) as ReturnType<
        typeof ownerStanding
      >['claimFreshStepUp'],
    };
    const bodies: string[] = [];
    const seen = async (answer: Promise<ApiResponse>) => {
      bodies.push(String((await answer).body));
    };
    await seen(w.call('GET /v1/accounts/seed-stages/:stage', '', { stage }));
    await seen(w.call('GET /v1/accounts/:id/factors/seed/:stage', '', { id: 'GITHUB', stage }));
    await seen(w.call('POST /v1/accounts/:id/factors/seed/:stage/commit', '', { id: 'GITHUB', stage }, proving));
    await seen(w.call('GET /v1/accounts', '', {}));
    await seen(w.call('GET /v1/accounts/seed-stages/:stage', '', { stage }).catch(() => ({ body: '' }) as ApiResponse));
    const code = totpCode(SEED, TotpParametersSchema.parse({}), Date.now()) ?? 'no-code';
    const text = bodies.join('\n');
    should(text).not.containEql(SEED);
    should(text).not.containEql(code);
    should(text).not.containEql([...SEED].reverse().join(''));
  });

  it('S109 should spend nothing on a refusal before the claim, spend the stage after it, and never let the machine token commit', async () => {
    const w = await seedWorld();
    const stage = await w.stage();
    const key = w.index.accounts.accounts.GITHUB?.key ?? '';
    let claims = 0;
    const proving = (given: `st_${string}`) => ({
      ...ownerStanding(),
      claimFreshStepUp: ((act: string, subject: string) => {
        claims += 1;
        return act === 'add-2fa-key' && subject === addTwoFactorKeySubject(key, given);
      }) as ReturnType<typeof ownerStanding>['claimFreshStepUp'],
    });
    const path = 'POST /v1/accounts/:id/factors/seed/:stage/commit' as const;
    // Refused before the claim: a ferret, and a stage nothing holds. No proof was asked for or spent.
    const ferretRefused = await w
      .call(
        path,
        '',
        { id: 'GITHUB', stage },
        { ...ferretStanding(F1), claimFreshStepUp: proving(stage).claimFreshStepUp },
      )
      .catch((error: unknown) => error as { status: number });
    should(ferretRefused).match({ status: 403 });
    const unknown = await w
      .call(path, '', { id: 'GITHUB', stage: 'st_000000000000000000000000' }, proving(stage))
      .catch((error: unknown) => error as { status: number });
    should(unknown).match({ status: 404 });
    should(claims).equal(0);
    // The machine's own token has no proof: it never commits, and the stage keeps waiting.
    should((await w.call(path, '', { id: 'GITHUB', stage })).status).equal(403);
    should(await w.call('GET /v1/accounts/seed-stages/:stage', '', { stage })).match({ status: 200 });
    // After the claim the stage is spent: saved once, then gone.
    should((await w.call(path, '', { id: 'GITHUB', stage }, proving(stage))).status).equal(200);
    should(claims).equal(1);
    const again = await w
      .call(path, '', { id: 'GITHUB', stage }, proving(stage))
      .catch((error: unknown) => error as { status: number });
    should(again).match({ status: 404 });
    should(claims).equal(1);
  });

  it('S82 should refuse a ferret the look-alike groups, and give the owner handles only', async () => {
    const w = await seedWorld();
    const refused = await w
      .call('GET /v1/accounts/look-alike', '', {}, ferretStanding(F1))
      .catch((error: unknown) => error as { status: number });
    should(refused).match({ status: 403 });
    const groups = await w.call('GET /v1/accounts/look-alike', '', {});
    should(JSON.parse(String(groups.body))).match({ v: 1 });
  });
});

describe('a ferret reading the hint: the browser identity', () => {
  const AT = '2026-11-27T09:00:00.000Z';
  /** `links` is made once the provider's sign-in id is known (it is assigned when saved). */
  const hintWith = async (links: ((google: string) => { links(): Promise<readonly IdentityLink[]> }) | undefined) => {
    const w = await seedWorld();
    await w.directory.putAccount('GOOGLE', { label: 'Google' });
    const google = await w.directory.addSignIn('GOOGLE', {
      place: { kind: 'site', domains: ['accounts.google.com'], match: [] },
    });
    await w.directory.addSignIn('GITHUB', {
      place: { kind: 'site', domains: ['github.com'], match: ['github.com'] },
      method: { kind: 'google', via: 'GOOGLE' },
    });
    const routes = accountRoutes({
      accounts: w.directory,
      ...(links === undefined ? {} : { links: links(google.id) }),
    });
    const answer = await routes['GET /v1/accounts/hint']({
      request: { ...request('GET', '/v1/accounts/hint'), query: new Map([['site', ['github.com']]]) },
      params: new Map(),
      ...ferretStanding(F1),
    } as CallContext);
    return JSON.parse(String(answer.body)) as { identity?: unknown };
  };

  it('should name the identity the provider account is live in, and the account it goes through', async () => {
    const body = await hintWith(google => ({
      links: async () => [{ signIn: google, identity: 'work', seenAt: AT, how: 'filled' } as IdentityLink],
    }));
    should(body.identity).eql({ identity: 'work', via: ['GOOGLE'] });
  });

  it('should say ambiguous, never pick, when two identities hold the provider account', async () => {
    const body = await hintWith(google => ({
      links: async () =>
        ['work', 'home'].map(identity => ({ signIn: google, identity, seenAt: AT, how: 'filled' }) as IdentityLink),
    }));
    should(body.identity).eql({ ambiguous: ['home', 'work'] });
  });

  it('should leave the identity out when there are no edges, no reader, or the edges cannot be read', async () => {
    should((await hintWith(() => ({ links: async () => [] }))).identity).be.undefined();
    should((await hintWith(undefined)).identity).be.undefined();
    should(
      (
        await hintWith(() => ({
          links: async () => {
            throw new Error('damaged');
          },
        }))
      ).identity,
    ).be.undefined();
  });
});

describe('a ferret reading the hint', () => {
  it('S13 I131 I165 should answer a ferret by site in the same shape whether or not an account signs in there', async () => {
    const w = await seedWorld();
    await w.directory.addSignIn('GITHUB', { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } });
    const routes = accountRoutes({ accounts: w.directory });
    const hintFor = async (site: string) => {
      const answer = await routes['GET /v1/accounts/hint']({
        request: { ...request('GET', '/v1/accounts/hint'), query: new Map([['site', [site]]]) },
        params: new Map(),
        ...ferretStanding(F1),
      } as CallContext);
      should(answer.status).equal(200);
      should(String(answer.body)).not.match(/"fields"|"seals?"|"totp"|"params"|"recipe"|"proposals"|"factors"/u);
      return JSON.parse(String(answer.body)) as { site: string; hints: unknown[]; passkeys: string };
    };
    const known = await hintFor('github.com');
    const unknown = await hintFor('gitlab.com');
    should(known).match({ site: 'github.com', passkeys: 'off' });
    should(known.hints).have.length(1);
    should(Object.keys(unknown).sort()).eql(Object.keys(known).sort());
    should(unknown.hints).eql([]);
  });
});

describe('where each account lives, on a daemon that keeps no graph', () => {
  it('should answer 503 for the read and for forgetting, never an empty graph', async () => {
    const w = await seedWorld();
    const routes = accountRoutes({ accounts: w.directory });
    const call = (path: string, params: Map<string, string> = new Map()) =>
      ({ request: request('GET', path), params, ...ownerStanding() }) as CallContext;
    const read = routes['GET /v1/accounts/identity-links'](call('/v1/accounts/identity-links'));
    await should(read).be.rejectedWith({ status: 503, code: 'unavailable' });
    const forget = routes['DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity'](
      call(
        '/x',
        new Map([
          ['signIn', 'si_0000000000000001'],
          ['identity', 'work'],
        ]),
      ),
    );
    await should(forget).be.rejectedWith({ status: 503, code: 'unavailable' });
    const readOnly = accountRoutes({ accounts: w.directory, links: { links: async () => [] } });
    const refused = readOnly['DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity'](
      call(
        '/x',
        new Map([
          ['signIn', 'si_0000000000000001'],
          ['identity', 'work'],
        ]),
      ),
    );
    await should(refused).be.rejectedWith({ status: 503, code: 'unavailable' });
  });
});

describe('the sign-in trees route (W1-7)', () => {
  it('should answer 503 on a daemon that keeps no graph, and an empty list when the graph holds nothing', async () => {
    const w = await seedWorld();
    const call = () =>
      ({ request: request('GET', '/v1/accounts/sign-in-trees'), params: new Map(), ...ownerStanding() }) as CallContext;
    await should(accountRoutes({ accounts: w.directory })['GET /v1/accounts/sign-in-trees'](call())).be.rejectedWith({
      status: 503,
      code: 'unavailable',
    });
    const answer = await accountRoutes({ accounts: w.directory, links: { links: async () => [] } })[
      'GET /v1/accounts/sign-in-trees'
    ](call());
    should(JSON.parse(String(answer.body))).eql({ v: 1, trees: [] });
  });

  it('should refuse a ferret', async () => {
    const w = await seedWorld();
    const routes = accountRoutes({ accounts: w.directory, links: { links: async () => [] } });
    const refused = routes['GET /v1/accounts/sign-in-trees']({
      request: request('GET', '/v1/accounts/sign-in-trees'),
      params: new Map(),
      ...ferretStanding(F1),
    } as CallContext);
    await should(refused).be.rejected();
  });
});

describe('docker sign-in over the wire (W3-3a2)', () => {
  it('should read off by default, refuse a ferret before the body, and turn off with no hold', async () => {
    const h = await host();
    const fresh = await h.request('GET', '/v1/accounts/docker-sign-in');
    should(fresh.status).equal(200);
    should(fresh.json<{ enabled: boolean }>().enabled).equal(false);
    should((await h.request('GET', '/v1/accounts/docker-sign-in', { as: ferret('F1') })).status).equal(403);
    const refused = await h.request('PUT', '/v1/accounts/docker-sign-in', { body: 'not json', as: ferret('F1') });
    should(refused.status).equal(403);
    const off = await h.request('PUT', '/v1/accounts/docker-sign-in', { body: { enabled: false } });
    should(off.status).equal(200);
    should(off.json()).have.properties({ enabled: false });
  });
  it('should refuse a body that is not exactly { enabled: boolean }', async () => {
    const h = await host();
    for (const body of [{}, { enabled: 'yes' }, { enabled: true, extra: 1 }]) {
      const answer = await h.request('PUT', '/v1/accounts/docker-sign-in', { body });
      should(answer.status).be.within(400, 499);
    }
  });
  it('should hold a turn-on for the owner (or refuse it off Linux), never switching it on at once', async () => {
    const h = await host();
    const on = await h.request('PUT', '/v1/accounts/docker-sign-in', { body: { enabled: true } });
    const code = on.json<{ code?: string }>().code;
    should(['held_for_owner', 'linux_only']).containEql(code);
    should((await h.request('GET', '/v1/accounts/docker-sign-in')).json<{ enabled: boolean }>().enabled).equal(false);
  });
});

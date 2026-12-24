/**
 * W1-15: A SIGN-IN RECIPE IS BOUND TO ITS EXACT HOSTS. Over the real routes, the real `account_propose` tool and the Asks fake:
 * the hosts are pinned when a sign-in is saved and never follow a later change of place, a recipe saved before hosts existed
 * reads them off its place, a place that cannot be written as exact origins needs approval (never widened), and a host the
 * recipe is not bound to waits for the owner even where a recipe's text would apply at once. Synthetic ids and text only.
 */
import { describe, expect, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import type { FerretId, StateFileDef } from '@ferretry/kernel/contract';
import { ferret, fixedClock, testHost, type TestHost } from '@ferretry/kernel/testing';
import {
  type AccountIndexDocument,
  type AccountList,
  addsHosts,
  originOfPlaceHost,
  type Place,
  RecipeHostsSchema,
  recipeBinding,
  type SignInSummary,
} from '../../../contract/routes/index.ts';
import accounts from '../../../daemon/index.ts';

const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const GITHUB = 'https://github.com';
const GOOGLE = 'https://accounts.google.com';
const indexDef = accounts.manifest.data.state.find(file => file.name === 'accounts') as StateFileDef;
const readIndex = (h: TestHost): AccountIndexDocument => JSON.parse(h.state('accounts').raw(indexDef) ?? '{}');

async function build(place: Place = site('github.com'), autoApply = false) {
  const store = new StubAsksV2Store();
  const h = await testHost({
    plugins: [accounts],
    clock: fixedClock('2026-11-01T12:00:00.000Z'),
    gate: new StandInAdmission(request =>
      request.arrival.kind === 'local' && request.arrival.privileged
        ? ferretStanding('F1' as FerretId)
        : ownerStanding(),
    ),
    uses: { agentControl: { allows: async () => true }, ferrets: { workFolder: async () => ({ folder: '/work/f1' }) } },
    fakes: {
      vault: new FakeVault(),
      sealed: new FakeSealedDocuments(),
      asks: store.view('accounts'),
      gate: new FakeGate(),
    },
  });
  await h.request('PUT', '/v1/accounts/GITHUB', {
    body: { label: 'GitHub', username: 'octo-fixture', password: 'synthetic-hosts-pw' },
  });
  const added = await h.request('POST', '/v1/accounts/GITHUB/sign-ins', {
    body: { place, recipe: 'Original steps', ...(autoApply ? { autoApplyRecipe: true } : {}) },
  });
  return { h, signIn: added.json<SignInSummary>() };
}

const summary = async (h: TestHost, id: string): Promise<SignInSummary> =>
  (await h.request('GET', '/v1/accounts')).json<AccountList>().signIns.find(each => each.id === id) as SignInSummary;

const propose = async (h: TestHost, signIn: string, recipe: string, hosts?: string[]) => {
  const answer = await h.tool(
    'account_propose',
    { signIn, recipe, why: 'Reads clearer', ...(hosts ? { hosts } : {}) },
    { as: ferret('F1') },
  );
  expect(answer.isError === true, answer.text).toBe(false);
};

describe('the hosts a recipe is bound to', () => {
  it('should be written down when a sign-in is saved: the exact origins its place names', async () => {
    const { h, signIn } = await build(site('github.com', 'gist.github.com:8443'));
    expect(signIn.recipeHosts).toEqual([GITHUB, 'https://gist.github.com:8443']);
    expect(readIndex(h).signIns[signIn.id]?.recipeHosts).toEqual([GITHUB, 'https://gist.github.com:8443']);
    expect(signIn.recipeNeedsApproval).toBeUndefined();
  });

  it('should NOT follow a later change of place: moving a sign-in never widens what its recipe may run on', async () => {
    const { h, signIn } = await build();
    const moved = await h.request('PUT', `/v1/accounts/sign-ins/${signIn.id}`, {
      body: { place: site('elsewhere.example') },
    });
    expect(moved.json<SignInSummary>().recipeHosts).toEqual([GITHUB]);
  });

  it("should change only on the owner's own write, which is their approval of exactly those hosts", async () => {
    const { h, signIn } = await build();
    const bound = await h.request('PUT', `/v1/accounts/sign-ins/${signIn.id}`, {
      body: { recipeHosts: [GITHUB, GOOGLE] },
    });
    expect(bound.json<SignInSummary>().recipeHosts).toEqual([GITHUB, GOOGLE]);
  });

  it('should be read off the place for a recipe saved before hosts existed, and pinned there when its place moves', async () => {
    const { h, signIn } = await build();
    const index = readIndex(h);
    const { recipeHosts: _gone, ...legacy } = index.signIns[signIn.id] as NonNullable<(typeof index.signIns)[string]>;
    h.state('accounts').plant(indexDef, JSON.stringify({ ...index, signIns: { [signIn.id]: legacy } }));
    expect((await summary(h, signIn.id)).recipeHosts).toEqual([GITHUB]);
    const moved = await h.request('PUT', `/v1/accounts/sign-ins/${signIn.id}`, {
      body: { place: site('elsewhere.example') },
    });
    expect(moved.json<SignInSummary>().recipeHosts).toEqual([GITHUB]);
  });

  it('should NEED APPROVAL, and bind nothing, when the place cannot be written as exact origins', async () => {
    for (const place of [{ kind: 'terminal', tool: 'sudo', host: 'studio-box' } as Place, site('app.example:443')]) {
      const { h, signIn } = await build(place);
      const read = await summary(h, signIn.id);
      expect(read.recipeNeedsApproval).toBe(true);
      expect(read.recipeHosts).toBeUndefined();
      expect(readIndex(h).signIns[signIn.id]?.recipeHosts).toBeUndefined();
    }
  });
});

describe('adding a host to a recipe is a loosening, held for the owner', () => {
  it('should NOT apply at once a proposal that adds a host, even where the owner let this sign-in apply recipes at once', async () => {
    const { h, signIn } = await build(site('github.com'), true);
    await propose(h, signIn.id, 'New steps', [GITHUB, 'https://login.evil.example']);
    const read = await summary(h, signIn.id);
    expect(read.recipe).toBe('Original steps');
    expect(read.recipeHosts).toEqual([GITHUB]);
    expect(read.proposals).toHaveLength(1);
    expect(read.proposals?.[0]?.hosts).toEqual([GITHUB, 'https://login.evil.example']);
  });

  it('should bind exactly the hosts the owner was shown once they approve, and not before', async () => {
    const { h, signIn } = await build();
    await propose(h, signIn.id, 'New steps', [GITHUB, GOOGLE]);
    const waiting = (await summary(h, signIn.id)).proposals?.[0];
    expect(waiting?.pin).toBeDefined();
    const approved = await h.request('POST', `/v1/accounts/sign-ins/${signIn.id}/recipe/proposals/${waiting?.id}`, {
      body: { decision: 'approve', pin: waiting?.pin },
    });
    expect(approved.status).toBe(200);
    const read = await summary(h, signIn.id);
    expect(read.recipe).toBe('New steps');
    expect(read.recipeHosts).toEqual([GITHUB, GOOGLE]);
  });

  it('should still apply at once a proposal that adds none (the same hosts, or none named)', async () => {
    const { h, signIn } = await build(site('github.com'), true);
    await propose(h, signIn.id, 'Second steps', [GITHUB]);
    expect((await summary(h, signIn.id)).recipe).toBe('Second steps');
    await propose(h, signIn.id, 'Third steps');
    const read = await summary(h, signIn.id);
    expect(read.recipe).toBe('Third steps');
    expect(read.recipeHosts).toEqual([GITHUB]);
  });

  it('should hold a proposal for a recipe that needs approval too: every host it names is new', async () => {
    const { h, signIn } = await build({ kind: 'terminal', tool: 'sudo', host: 'studio-box' }, true);
    await propose(h, signIn.id, 'New steps', [GITHUB]);
    expect((await summary(h, signIn.id)).recipe).toBe('Original steps');
  });

  it('should give two proposals that differ only in their hosts two different pins', async () => {
    const { h, signIn } = await build();
    await propose(h, signIn.id, 'Same steps', [GITHUB]);
    await propose(h, signIn.id, 'Same steps', [GITHUB, GOOGLE]);
    const [first, second] = (await summary(h, signIn.id)).proposals ?? [];
    expect(first?.pin).toBeDefined();
    expect(first?.pin).not.toBe(second?.pin);
  });
});

describe('the pure rules', () => {
  it('should read a place host as the one origin it spells over https, and nothing for a spelling that would change', () => {
    expect(originOfPlaceHost('github.com')).toBe(GITHUB);
    expect(originOfPlaceHost('localhost:3000')).toBe('https://localhost:3000');
    for (const host of ['a.example:443', 'user@a.example', 'a.example/path', '', 'sudo@box', 'A b'])
      expect(originOfPlaceHost(host)).toBeUndefined();
  });

  it('should bind to the stored hosts first, then the place, then nothing', () => {
    expect(recipeBinding({ place: site('a.example'), recipeHosts: [GOOGLE] })).toEqual({
      kind: 'bound',
      hosts: [GOOGLE],
      derived: false,
    });
    expect(recipeBinding({ place: site('a.example') })).toEqual({
      kind: 'bound',
      hosts: ['https://a.example'],
      derived: true,
    });
    expect(recipeBinding({ place: site('a.example', 'b.example:443') })).toEqual({ kind: 'needs-approval' });
    expect(recipeBinding({ place: site(...Array.from({ length: 9 }, (_, n) => `h${String(n)}.example`)) })).toEqual({
      kind: 'needs-approval',
    });
  });

  it('should call a loosening any proposed host the recipe is not bound to now', () => {
    const bound = recipeBinding({ place: site('a.example') });
    expect(addsHosts(bound, undefined)).toBe(false);
    expect(addsHosts(bound, ['https://a.example'])).toBe(false);
    expect(addsHosts(bound, ['https://a.example', GOOGLE])).toBe(true);
    expect(addsHosts({ kind: 'needs-approval' }, ['https://a.example'])).toBe(true);
  });

  it('should accept only exact origins: no path, wildcard, parent domain, upper case or default port', () => {
    expect(RecipeHostsSchema.safeParse([GITHUB, 'http://localhost:3000']).success).toBe(true);
    for (const bad of [
      'https://a.example/',
      'https://a.example/x',
      '*.a.example',
      'https://*.a.example',
      'HTTPS://a.example',
      'https://a.example:443',
      'a.example',
      'ftp://a.example',
    ])
      expect(RecipeHostsSchema.safeParse([bad]).success).toBe(false);
    expect(RecipeHostsSchema.safeParse([]).success).toBe(false);
    expect(RecipeHostsSchema.safeParse([GITHUB, GITHUB]).success).toBe(false);
  });
});

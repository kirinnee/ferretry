/**
 * G4 U8 — SHOW THE GRAPH. The links the daemon itself noticed (a saved fill that worked, then the page moving on, reported
 * through the Vault's `input.saved` hook exactly as Browsers reports them) are what `GET /v1/accounts/identity-links`
 * answers, joined to the account, the place and the provider the sign-in goes through; "Forget this link" takes that edge
 * and ONLY that edge. The real accounts daemon over the kernel's test host; synthetic accounts and text only.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  type AccountList,
  type ForgottenIdentityLink,
  type IdentityLinksView,
  IdentityLinksViewSchema,
  MAX_IDENTITY_LINKS,
} from '../../../contract/routes/index.ts';
import type { TestHost } from '@ferretry/kernel/testing';
import manifest from '../../../manifest.ts';
import { graphWorld, NOW, OTHER_PASSWORD, PASSWORD } from '../../support/daemon/graph-world.ts';

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

const world = async () => {
  const made = await graphWorld();
  hosts.push(made.h);
  return made;
};
const TOKEN_LIKE = OTHER_PASSWORD;

const read = async (h: TestHost) => await h.request('GET', '/v1/accounts/identity-links');

describe('where each account lives, from the links the daemon noticed', () => {
  it('should render the real links: the account, the place, the provider it goes through, the identity and when', async () => {
    const w = await world();
    const answer = await read(w.h);
    expect(answer.status, answer.body).toBe(200);
    const view = IdentityLinksViewSchema.parse(answer.json<IdentityLinksView>());
    const github = view.links.find(link => link.account.id === 'GITHUB');
    expect(github).toMatchObject({
      signIn: w.idOf('GITHUB'),
      account: { id: 'GITHUB', label: 'GitHub' },
      place: { kind: 'site', domains: ['github.com'] },
      identity: 'work',
      how: 'filled',
      via: { id: 'GOOGLE', label: 'Google alice' },
    });
    expect(github?.seenAt).toBe(NOW);
    const google = view.links.find(link => link.account.id === 'GOOGLE');
    expect(google).toMatchObject({ identity: 'work', place: { domains: ['accounts.google.com'] } });
    expect(google?.via).toBeUndefined();
  });

  it('should answer no credential, token or profile value, nor a username or which fields exist', async () => {
    const w = await world();
    const body = (await read(w.h)).body;
    for (const value of [PASSWORD, TOKEN_LIKE, 'alice-fixture', 'octo-fixture'])
      expect(body, value).not.toContain(value);
    expect(body).not.toMatch(/"(?:password|username|fields|factors|seal|totp|cookie|token|profile)"/u);
  });

  it('should be the owner’s: a ferret and a device without secrets use are refused, the hint stays the ferret’s read', async () => {
    const w = await world();
    w.as('ferret');
    expect((await read(w.h)).status).toBe(403);
    expect((await w.h.request('DELETE', `/v1/accounts/sign-ins/${w.idOf('GITHUB')}/identity-links/work`)).status).toBe(
      403,
    );
    w.as({ use: false, configure: false });
    const refused = await read(w.h);
    expect(refused.status).toBe(403);
    expect(refused.json<{ code: string }>().code).toBe('grant_device_not_granted');
    w.as({ use: true, configure: false });
    expect((await read(w.h)).status).toBe(200);
    const forget = await w.h.request('DELETE', `/v1/accounts/sign-ins/${w.idOf('GITHUB')}/identity-links/work`);
    expect(forget.status).toBe(403);
    expect(forget.json<{ code: string }>().code).toBe('grant_device_not_granted');
    w.as('owner');
    expect((await read(w.h)).json<IdentityLinksView>().links).toHaveLength(2);
  });

  it('should forget the edge and no account, no sign-in and no login: the data is kept', async () => {
    const w = await world();
    const before = (await w.h.request('GET', '/v1/accounts')).json<AccountList>();
    const gone = await w.h.request('DELETE', `/v1/accounts/sign-ins/${w.idOf('GITHUB')}/identity-links/work`);
    expect(gone.status, gone.body).toBe(200);
    expect(gone.json<ForgottenIdentityLink>()).toEqual({ signIn: w.idOf('GITHUB'), identity: 'work', forgotten: true });

    const after = (await read(w.h)).json<IdentityLinksView>();
    expect(after.links.map(link => link.account.id)).toEqual(['GOOGLE']);
    // Not one account or sign-in was touched: the listing is the one it was, apart from nothing.
    const listed = (await w.h.request('GET', '/v1/accounts')).json<AccountList>();
    expect(listed.accounts.map(account => [account.id, account.fields.password])).toEqual(
      before.accounts.map(account => [account.id, account.fields.password]),
    );
    expect(listed.signIns.map(signIn => signIn.id)).toEqual(before.signIns.map(signIn => signIn.id));
    expect(listed.signIns.find(signIn => signIn.account === 'GITHUB')?.method).toMatchObject({ via: 'GOOGLE' });
    // The saved login is still the Vault's to type: forgetting a note never signed anything out.
    expect(await w.provider.fill('GITHUB', 'password', 0)).toBe(TOKEN_LIKE);
  });

  it('should say forgotten false for a link that is not there, and refuse an identity that is not a key', async () => {
    const w = await world();
    const path = (identity: string) => `/v1/accounts/sign-ins/${w.idOf('GITHUB')}/identity-links/${identity}`;
    expect((await w.h.request('DELETE', path('home'))).json<ForgottenIdentityLink>().forgotten).toBe(false);
    expect((await w.h.request('DELETE', path('Not%20A%20Key'))).status).toBe(400);
    expect((await w.h.request('DELETE', '/v1/accounts/sign-ins/not-a-sign-in/identity-links/work')).status).toBe(400);
    expect((await read(w.h)).json<IdentityLinksView>().links).toHaveLength(2);
  });

  it('should leave a link whose sign-in is gone out of the view, and the file alone', async () => {
    const w = await world();
    expect((await w.h.request('DELETE', `/v1/accounts/sign-ins/${w.idOf('GITHUB')}`)).status).toBe(200);
    const view = (await read(w.h)).json<IdentityLinksView>();
    expect(view.links.map(link => link.account.id)).toEqual(['GOOGLE']);
  });
});

describe('only the governed Accounts action restores a forgotten link', () => {
  it('should refuse narrowed devices and ferrets, and restore only the current forgetting for a full-grant owner', async () => {
    const w = await world();
    const base = `/v1/accounts/sign-ins/${w.idOf('GITHUB')}/identity-links/work`;
    expect((await w.h.request('DELETE', base)).status).toBe(200);
    const view = (await read(w.h)).json<IdentityLinksView>();
    const held = view.forgotten?.find(each => each.signIn === w.idOf('GITHUB'));
    expect(held).toBeDefined();
    const body = { forgottenAt: held?.forgottenAt };
    const before = [...w.h.state('accounts').files.entries()];
    for (const actor of ['ferret', { use: false, configure: false }, { use: true, configure: false }] as const) {
      w.as(actor);
      expect((await w.h.request('POST', `${base}/link-again`, { body })).status).toBe(403);
      expect(await w.approve(`accounts.identity-relink:${w.idOf('GITHUB')}:work:${held?.forgottenAt}`)).toBe('applied');
      expect([...w.h.state('accounts').files.entries()]).toEqual(before);
    }
    w.as({ use: true, configure: true, stepUp: false });
    const stepUp = await w.h.request('POST', `${base}/link-again`, { body });
    expect(stepUp.status).toBe(403);
    expect(stepUp.json<{ code: string }>().code).toBe('grant_step_up_required');
    expect([...w.h.state('accounts').files.entries()]).toEqual(before);
    w.as({ use: true, configure: true });
    const stale = await w.h.request('POST', `${base}/link-again`, {
      body: { forgottenAt: '2020-01-01T00:00:00.000Z' },
    });
    expect(stale.status).toBe(409);
    expect(stale.json<{ code: string }>().code).toBe('stale_forgetting');
    expect((await w.h.request('POST', `${base}/link-again`, { body: { forgottenAt: 'bad' } })).status).toBe(400);
    const linked = await w.h.request('POST', `${base}/link-again`, { body });
    expect(linked.status, linked.body).toBe(200);
    expect(linked.json()).toEqual({ signIn: w.idOf('GITHUB'), identity: 'work', linked: true });
    const after = (await read(w.h)).json<IdentityLinksView>();
    expect(after.links.find(each => each.signIn === w.idOf('GITHUB'))?.how).toBe('owner');
    expect(after.forgotten).toEqual([]);
    expect((await w.h.request('POST', `${base}/link-again`, { body })).status).toBe(409);
  });
});

describe('capacity refusals over the owner routes', () => {
  it('should return a clear 409 and preserve every held pair when the forgotten list is full', async () => {
    const w = await world();
    const file = manifest.data.state.find(each => each.name === 'identity-links');
    if (file === undefined) throw new Error('Accounts declares no graph');
    const links = (await read(w.h))
      .json<IdentityLinksView>()
      .links.map(({ signIn, identity, seenAt, how }) => ({ signIn, identity, seenAt, how }));
    const forgotten = Array.from({ length: MAX_IDENTITY_LINKS }, (_, n) => ({
      signIn: `si_${(n + 1).toString(16).padStart(16, '0')}`,
      identity: 'home',
      forgottenAt: NOW,
    }));
    w.h.state('accounts').plant(file, JSON.stringify({ format: 1, links, forgotten, proposals: [] }));
    const before = [...w.h.state('accounts').files.entries()];
    const response = await w.h.request('DELETE', `/v1/accounts/sign-ins/${w.idOf('GITHUB')}/identity-links/work`);
    expect(response.status, response.body).toBe(409);
    expect(response.json<{ error: string; code: string }>()).toMatchObject({
      code: 'capacity',
      error: expect.stringContaining('forgotten-link list is full'),
    });
    expect([...w.h.state('accounts').files.entries()]).toEqual(before);
  });
});

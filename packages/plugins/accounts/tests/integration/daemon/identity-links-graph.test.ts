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
} from '../../../contract/routes/index.ts';
import type { TestHost } from '@ferretry/kernel/testing';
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

/**
 * P14: connecting with a classic personal access token, through the real daemon half over a scripted GitHub. What is
 * proved: the route's refusals (who may call, what shape, what scopes, what GitHub says), that the token is sealed in
 * the SAME store as a sign-in's and appears in no response, log, audit line or readable state, the replace flow, the
 * 401 note, and the disconnect words.
 */
import { describe, expect, test } from 'bun:test';
import {
  deviceStanding,
  FakeGate,
  ferretStanding,
  ownerStanding,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import type { CallStanding } from '@ferretry/kernel/contract';
import type { SealedDocumentDef, SealedDocumentHandle } from '@ferretry/core-vault/contract';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import type { StatePort } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import {
  GIT_ACCOUNT_TOKENS,
  GITHUB_NEW_TOKEN_URL,
  GITHUB_SCOPES,
  GITHUB_TOKEN_SCOPES,
  GitAccountsPort,
  GitTokenConnectedSchema,
  missingGithubScopes,
  parseGrantedScopes,
  refuseTokenKind,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FAKE_TOKEN, FakeGithub } from './fake-github.ts';
import { ghHost } from './gh-host.ts';

const CLASSIC = `ghp_${'q7Zk'.repeat(9)}`;
const NEWER = `ghp_${'m3Xv'.repeat(9)}`;
const ALL_SCOPES = GITHUB_TOKEN_SCOPES.join(', ');

class SpySealed extends FakeSealedDocuments {
  handle: SealedDocumentHandle | undefined;
  override open(own: StatePort, document: SealedDocumentDef): SealedDocumentHandle {
    const opened = super.open(own, document);
    if (document === GIT_ACCOUNT_TOKENS) this.handle = opened;
    return opened;
  }
}

async function boot(github: FakeGithub, standing: () => CallStanding = () => ownerStanding()) {
  const sealed = new SpySealed();
  const gate = new FakeGate();
  const host = await testHost({
    plugins: [daemon],
    ...ghHost(),
    gate: new StandInAdmission(standing),
    fakes: { sealed, gate },
    fetch: github.fetch,
  });
  const responses: string[] = [];
  const request = async (method: string, path: string, body?: unknown) => {
    const response = await host.request(method, path, body === undefined ? {} : { body });
    responses.push(response.body);
    return response;
  };
  const connect = (body: unknown) => request('POST', '/v1/git-accounts/github/token', body);
  return { host, sealed, gate, request, responses, connect };
}

/** Everything a client could ever read or an operator could ever grep, scanned for a typed token. */
function expectNoTokenAnywhere(
  tokens: readonly string[],
  world: { responses: string[]; host: Awaited<ReturnType<typeof boot>>['host']; gate: FakeGate },
): void {
  const readable = [
    ...world.responses,
    ...world.host.logs.map(log => `${log.message} ${JSON.stringify(log.fields ?? {})}`),
    JSON.stringify(world.gate.audits),
    // The one readable state file holds who is connected; the token lives only in the sealed document.
    JSON.stringify([...world.host.state('git-accounts').files.entries()].filter(([name]) => name === 'accounts.json')),
  ].join('\n');
  for (const token of tokens) expect(readable).not.toContain(token);
}

/** Waits for a write the daemon makes without being waited on. */
async function until(done: () => Promise<boolean>): Promise<void> {
  for (let look = 0; look < 200; look += 1) {
    if (await done()) return;
    await Bun.sleep(5);
  }
  throw new Error('the daemon never wrote it');
}

const classic = (github: FakeGithub, scopes = ALL_SCOPES) => {
  github.scopesHeader = scopes;
};

describe('connecting with a token', () => {
  test('checks it with GET /user, seals it where a sign-in token goes, records connectedBy: token, and answers no token', async () => {
    const github = new FakeGithub();
    classic(github);
    const world = await boot(github);
    const answer = await world.connect({ token: CLASSIC });
    expect(answer.status).toBe(200);
    expect(GitTokenConnectedSchema.parse(answer.json())).toEqual({
      accountId: 'github-4242',
      login: 'octo-fake',
      scopes: [...GITHUB_TOKEN_SCOPES],
      replaced: false,
    });
    // One call, to api.github.com only, with the token as the bearer: nothing else sees it.
    expect(github.seen.map(call => [call.method, new URL(call.url).host, new URL(call.url).pathname])).toEqual([
      ['GET', 'api.github.com', '/user'],
    ]);
    expect(github.seen[0]?.authorization).toBe(`Bearer ${CLASSIC}`);
    // Sealed in the same document a sign-in's token uses.
    expect(await world.sealed.handle?.get('github-4242' as never)).toBe(CLASSIC);
    const list = (await world.request('GET', '/v1/git-accounts')).json<Array<Record<string, unknown>>>();
    expect(list).toEqual([
      expect.objectContaining({ id: 'github-4242', connectedBy: 'token', scopes: [...GITHUB_TOKEN_SCOPES] }),
    ]);
    expect(list[0]).not.toHaveProperty('needsReconnect');
    // The audit line is the same as a sign-in's: the account id, never the token.
    expect(world.gate.audits).toHaveLength(1);
    expect(world.gate.audits[0]).toMatchObject({
      subject: 'github-4242',
      outcome: 'succeeded',
      actor: { kind: 'host' },
    });
    expect(String(world.gate.audits[0]?.event)).toContain('git-account.added');
    expectNoTokenAnywhere([CLASSIC], world);
  });

  test('the device flow records connectedBy: device, so the screen can say how for both', async () => {
    const github = new FakeGithub();
    github.tokenAnswers = [{ access_token: FAKE_TOKEN, scope: 'read:user' }];
    const world = await boot(github);
    const flow = (await world.request('POST', '/v1/git-accounts/github/device', {})).json<{ flowId: string }>();
    await world.host.clock.advance(5000);
    await world.request('GET', `/v1/git-accounts/github/device/${flow.flowId}`);
    const list = (await world.request('GET', '/v1/git-accounts')).json<Array<{ connectedBy?: string }>>();
    expect(list.map(account => account.connectedBy)).toEqual(['device']);
  });
});

describe('what the route refuses, with a sentence and nothing stored', () => {
  async function refused(body: unknown, prepare: (github: FakeGithub) => void = classic) {
    const github = new FakeGithub();
    prepare(github);
    const world = await boot(github);
    const answer = await world.connect(body);
    const sealed = (await world.sealed.handle?.names()) ?? [];
    expect(sealed).toEqual([]);
    expect((await world.request('GET', '/v1/git-accounts')).json()).toEqual([]);
    expect(world.gate.audits).toEqual([]);
    return { github, world, answer };
  }

  test('a fine-grained token is refused before it leaves the machine', async () => {
    const typed = `github_pat_${'A1'.repeat(30)}`;
    const { github, world, answer } = await refused({ token: typed });
    expect(answer.status).toBe(400);
    expect(answer.json()).toMatchObject({ code: 'token_wrong_kind' });
    expect(answer.body).toContain('fine-grained');
    expect(github.seen).toEqual([]);
    expectNoTokenAnywhere([typed], world);
  });

  test('an app or sign-in token, and a value that is not a token, are refused the same way', async () => {
    for (const typed of [FAKE_TOKEN, `ghs_${'z'.repeat(36)}`, 'hunter2', 'ghp_short']) {
      const { github, world, answer } = await refused({ token: typed });
      expect([answer.status, answer.json<{ code: string }>().code]).toEqual([400, 'token_wrong_kind']);
      expect(github.seen).toEqual([]);
      expectNoTokenAnywhere([typed], world);
    }
  });

  test('a token that is not JSON, a wrong shape, an extra field or a huge body is refused without echoing a word of it', async () => {
    const github = new FakeGithub();
    classic(github);
    const world = await boot(github);
    for (const body of [
      {},
      { token: '' },
      { token: 5 },
      { token: CLASSIC, extra: 1 },
      { token: CLASSIC, replace: 'yes' },
      { [CLASSIC]: true },
    ]) {
      const answer = await world.connect(body);
      expect([answer.status, answer.json<{ code: string }>().code]).toEqual([400, 'invalid_request']);
      expect(JSON.stringify(answer.json())).not.toContain(CLASSIC);
    }
    const huge = await world.connect({ token: 'x'.repeat(5000) });
    expect(huge.status).toBeGreaterThanOrEqual(400);
    expect(github.seen).toEqual([]);
    expectNoTokenAnywhere([CLASSIC], world);
  });

  test('a classic token missing scopes is refused naming exactly the missing ones', async () => {
    const { answer, world } = await refused({ token: CLASSIC }, github =>
      classic(github, 'read:user, user:email, repo'),
    );
    expect(answer.status).toBe(400);
    expect(answer.json()).toMatchObject({ code: 'token_missing_scopes' });
    const message = answer.json<{ error: string }>().error;
    for (const name of ['read:org', 'write:public_key', 'write:ssh_signing_key']) expect(message).toContain(name);
    for (const name of ['repo,', 'read:user', 'user:email']) expect(message).not.toContain(name);
    expectNoTokenAnywhere([CLASSIC], world);
  });

  test('a token with no scope at all is missing every one of them', async () => {
    const { answer } = await refused({ token: CLASSIC }, github => classic(github, ''));
    expect(answer.json<{ error: string }>().error).toContain(GITHUB_SCOPES[GITHUB_SCOPES.length - 1] as string);
  });

  test('a token GitHub answers with no scopes header (fine-grained in disguise) is not a classic token', async () => {
    const { answer } = await refused({ token: CLASSIC }, github => {
      github.scopesHeader = null;
    });
    expect(answer.json()).toMatchObject({ code: 'token_wrong_kind' });
  });

  test('GitHub saying 401 is "does not accept that token"; any other failure is a retry, and neither stores anything', async () => {
    const unauthorized = await refused({ token: CLASSIC }, github => {
      classic(github);
      github.userStatus = 401;
    });
    expect(unauthorized.answer.status).toBe(400);
    expect(unauthorized.answer.json()).toMatchObject({ code: 'token_rejected' });
    expect(unauthorized.answer.json<{ error: string }>().error).toContain('does not accept that token');
    const down = await refused({ token: CLASSIC }, github => {
      classic(github);
      github.userStatus = 500;
    });
    expect(down.answer.status).toBe(502);
    expectNoTokenAnywhere([CLASSIC], down.world);
  });

  test('a good token whose /user answer says no who it is for is refused (502) and nothing is stored', async () => {
    const { answer, world } = await refused({ token: CLASSIC }, github => {
      classic(github);
      github.user = { message: 'surprise' };
    });
    expect(answer.status).toBe(502);
    expect(answer.json()).toMatchObject({ code: 'provider_refused' });
    expect(answer.json<{ error: string }>().error).toContain('did not say who that token is for');
    expectNoTokenAnywhere([CLASSIC], world);
  });

  test('a token for another login than the step needs is refused and not stored', async () => {
    const { answer } = await refused({ token: CLASSIC, expectedLogin: 'someone-else' });
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: 'wrong_login' });
    expect(answer.json<{ error: string }>().error).toContain('@octo-fake');
  });

  test('an unknown provider has no token path', async () => {
    const world = await boot(new FakeGithub());
    expect((await world.request('POST', '/v1/git-accounts/gitlab/token', { token: CLASSIC })).status).toBe(404);
  });
});

describe('who may connect with a token (person only, never a ferret)', () => {
  test('a ferret is refused and GitHub is never asked', async () => {
    const github = new FakeGithub();
    classic(github);
    const world = await boot(github, () => ferretStanding('f1' as never));
    const answer = await world.connect({ token: CLASSIC });
    expect(answer.status).toBe(403);
    expect(github.seen).toEqual([]);
    expect((await world.sealed.handle?.names()) ?? []).toEqual([]);
  });

  test('a paired device without secrets.configure (so without its passkey step-up) is refused', async () => {
    const github = new FakeGithub();
    classic(github);
    const noConfigure = deviceStanding('phone', {
      fleet: { use: true, configure: true },
      secrets: { use: true, configure: false },
    } as never);
    const world = await boot(github, () => noConfigure);
    expect((await world.connect({ token: CLASSIC })).status).toBe(403);
    expect(github.seen).toEqual([]);
  });
});

describe('an account that is already connected', () => {
  async function signedInAlready() {
    const github = new FakeGithub();
    github.tokenAnswers = [{ access_token: FAKE_TOKEN, scope: 'read:user' }];
    const world = await boot(github);
    const flow = (await world.request('POST', '/v1/git-accounts/github/device', {})).json<{ flowId: string }>();
    await world.host.clock.advance(5000);
    await world.request('GET', `/v1/git-accounts/github/device/${flow.flowId}`);
    classic(github);
    github.seen.length = 0;
    return { github, world };
  }

  test('is not replaced unless the person chooses to: a 409 that changes nothing', async () => {
    const { github, world } = await signedInAlready();
    const answer = await world.connect({ token: CLASSIC });
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: 'already_connected' });
    expect(answer.json<{ error: string }>().error).toContain('by sign-in');
    expect(await world.sealed.handle?.get('github-4242' as never)).toBe(FAKE_TOKEN);
    const [account] = (await world.request('GET', '/v1/git-accounts')).json<Array<{ connectedBy: string }>>();
    expect(account?.connectedBy).toBe('device');
    expect(github.seen).toHaveLength(1); // the check of who it is for, and no write
  });

  test('a GPG-signing account is not swapped for a token that cannot manage GPG keys', async () => {
    const { world } = await signedInAlready();
    await world.host.provided(GitAccountsPort).recordKeys('github-4242' as never, {
      signing: {
        title: 'kept',
        hostKeyId: '9',
        format: 'gpg',
        openpgpFingerprint: 'B'.repeat(40),
        source: 'generated',
      },
    });
    // A GPG key needs admin:gpg_key to be kept; this token has none, so the swap is refused rather than silently weaker.
    const refusedSwap = await world.connect({ token: CLASSIC, replace: true });
    expect(refusedSwap.status).toBe(409);
    expect(await world.sealed.handle?.get('github-4242' as never)).toBe(FAKE_TOKEN);
  });

  test('replace: true on an account without a GPG key swaps the token and keeps the creation date', async () => {
    const { world } = await signedInAlready();
    const before = (await world.request('GET', '/v1/git-accounts')).json<Array<{ createdAt: string }>>()[0]?.createdAt;
    const answer = await world.connect({ token: CLASSIC, replace: true });
    expect(answer.json()).toMatchObject({ accountId: 'github-4242', replaced: true });
    expect(await world.sealed.handle?.get('github-4242' as never)).toBe(CLASSIC);
    const [account] = (await world.request('GET', '/v1/git-accounts')).json<
      Array<{ connectedBy: string; createdAt: string }>
    >();
    expect(account).toMatchObject({ connectedBy: 'token', createdAt: before });
    expectNoTokenAnywhere([CLASSIC, FAKE_TOKEN], world);
  });

  test('a new token for a token account is a replace too, and it must be chosen', async () => {
    const github = new FakeGithub();
    classic(github);
    const world = await boot(github);
    await world.connect({ token: CLASSIC });
    const again = await world.connect({ token: NEWER });
    expect(again.json()).toMatchObject({ code: 'already_connected' });
    expect(again.json<{ error: string }>().error).toContain('with a token');
    expect((await world.connect({ token: NEWER, replace: true })).json()).toMatchObject({ replaced: true });
    expect(await world.sealed.handle?.get('github-4242' as never)).toBe(NEWER);
    expectNoTokenAnywhere([CLASSIC, NEWER], world);
  });
});

describe('when GitHub stops accepting the token', () => {
  test('a 401 on a later call marks the account "needs reconnect"; a new token clears it', async () => {
    const github = new FakeGithub();
    classic(github);
    const world = await boot(github);
    await world.connect({ token: CLASSIC });
    const port = world.host.provided(GitAccountsPort);
    github.userStatus = 401;
    expect((await port.api('github-4242' as never, { method: 'GET', path: '/user' })).status).toBe(401);
    // The second look at the 401 settles on its own a moment later.
    await until(
      async () =>
        (await world.request('GET', '/v1/git-accounts')).json<Array<{ needsReconnect?: boolean }>>()[0]
          ?.needsReconnect === true,
    );
    // The sign-out is written on the account, and said to the person.
    const recorded = async () =>
      (await world.request('GET', '/v1/git-accounts')).json<Array<{ signedOut?: { at: string } }>>()[0]?.signedOut;
    await until(async () => (await recorded()) !== undefined);
    github.userStatus = 200;
    await port.api('github-4242' as never, { method: 'GET', path: '/user' });
    await until(async () => (await recorded()) === undefined);
    github.userStatus = 401;
    await port.api('github-4242' as never, { method: 'GET', path: '/user' });
    await until(async () => (await recorded()) !== undefined);
    github.userStatus = 200;
    await world.connect({ token: NEWER, replace: true });
    const [fixed] = (await world.request('GET', '/v1/git-accounts')).json<Array<{ needsReconnect?: boolean }>>();
    expect(fixed).not.toHaveProperty('needsReconnect');
  });
});

describe('disconnecting a token account', () => {
  test('deletes the keys Ferretry made, forgets the token, points at the token list, and never calls an OAuth revoke', async () => {
    const github = new FakeGithub();
    classic(github);
    const world = await boot(github);
    await world.connect({ token: CLASSIC });
    github.seen.length = 0;
    const removed = await world.request('DELETE', '/v1/git-accounts/github-4242');
    expect(removed.status).toBe(200);
    expect(removed.json()).toMatchObject({
      removed: true,
      connectedBy: 'token',
      revokeAt: 'https://github.com/settings/tokens',
    });
    expect(await world.sealed.handle?.names()).toEqual([]);
    // Nothing went to the OAuth app endpoints (revoke, grant, authorizations), or to github.com at all.
    expect(github.seen.every(call => new URL(call.url).host === 'api.github.com')).toBe(true);
    expect(github.seen.some(call => /applications|authorizations|grant|revoke/u.test(new URL(call.url).pathname))).toBe(
      false,
    );
    expectNoTokenAnywhere([CLASSIC], world);
  });
});

describe('the pure rules', () => {
  test('a larger scope covers the smaller ones GitHub folds into it', () => {
    expect(missingGithubScopes(parseGrantedScopes(ALL_SCOPES))).toEqual([]);
    expect(missingGithubScopes(['repo', 'user', 'admin:org', 'admin:public_key', 'admin:ssh_signing_key'])).toEqual([]);
    expect(missingGithubScopes(['repo', 'read:org', 'write:public_key', 'write:ssh_signing_key', 'read:user'])).toEqual(
      ['user:email'],
    );
    expect(missingGithubScopes(['public_repo', 'read:org', 'read:public_key'])).toEqual([
      'read:user',
      'user:email',
      'write:public_key',
      'write:ssh_signing_key',
      'repo',
    ]);
  });

  test('the new-token link ticks exactly the scopes the sign-in would have asked, with admin for the two key scopes', () => {
    expect(missingGithubScopes([...GITHUB_TOKEN_SCOPES])).toEqual([]);
    expect(new URL(GITHUB_NEW_TOKEN_URL).origin + new URL(GITHUB_NEW_TOKEN_URL).pathname).toBe(
      'https://github.com/settings/tokens/new',
    );
  });

  test('token kinds', () => {
    expect(refuseTokenKind(CLASSIC)).toBeUndefined();
    expect(refuseTokenKind('0123456789abcdef0123456789abcdef01234567')).toBeUndefined();
    expect(refuseTokenKind('github_pat_abc')).toContain('fine-grained');
    expect(refuseTokenKind('gho_abc')).toContain('not a personal access token');
    expect(refuseTokenKind('')).toContain('classic');
  });
});

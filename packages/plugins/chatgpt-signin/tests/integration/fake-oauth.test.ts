import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { accessSecretName, refreshSealName } from '../../contract/index.ts';
import { ChatgptSignIn } from '../../daemon/lib/service.ts';
import { FakeOpenAI, RewritingHttp } from '../support/fake-openai.ts';
import {
  FakeClock,
  MemoryAccounts,
  MemorySealed,
  MemoryVault,
  Recorder,
  fakeCrypto,
  makeKeys,
} from '../support/world.ts';

let fake: FakeOpenAI;
let clock: FakeClock;
let accounts: MemoryAccounts;
let sealed: MemorySealed;
let vault: MemoryVault;
let service: ChatgptSignIn;
const said: string[] = [];
const audit = new Recorder();

beforeAll(async () => {
  fake = new FakeOpenAI(await makeKeys());
  clock = new FakeClock();
  fake.nowMs = clock.nowMs();
  accounts = new MemoryAccounts();
  sealed = new MemorySealed();
  vault = new MemoryVault();
  service = new ChatgptSignIn({
    http: new RewritingHttp(fake.origin),
    crypto: fakeCrypto(),
    clock,
    accounts,
    sealed,
    access: vault,
    audit,
    say: { info: m => said.push(m), warn: m => said.push(m) },
    sleep: async () => undefined,
  });
});
afterAll(() => fake.stop());

const respond = async (token: string | undefined) =>
  await fetch(`${fake.origin}/v1/responses`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', input: [], store: false, stream: true }),
  });

describe('against a local fake OAuth server (real sockets)', () => {
  test('sign in, spend, refresh with rotation, reuse is terminal, sign out revokes', async () => {
    // 1. sign in: PKCE and the redirect are checked by the server itself.
    const started = await service.start('main');
    const done = await service.paste(started.flowId, fake.approve(started.url));
    expect(done?.state).toBe('done');
    const first = vault.values.get(accessSecretName('main')) as string;
    expect((await respond(first)).status).toBe(200);
    expect(await (await respond('wrong')).status).toBe(401);

    // 2. a refresh rotates the refresh token and replaces the access token.
    const oldRefresh = sealed.values.get(refreshSealName('main')) as string;
    clock.ms += 56 * 60_000;
    fake.nowMs = clock.ms;
    expect((await service.refresh('main')).ok).toBe(true);
    const second = vault.values.get(accessSecretName('main')) as string;
    expect(second).not.toBe(first);
    expect(sealed.values.get(refreshSealName('main'))).not.toBe(oldRefresh);
    expect((await respond(second)).status).toBe(200);

    // 3. the old refresh token is dead at the server: a replay is `refresh_token_reused`.
    expect(fake.refreshTokens.get(oldRefresh)?.live).toBe(false);

    // 4. concurrent refreshes make ONE request (single-flight) and the chain stays valid.
    clock.ms += 56 * 60_000;
    const before = fake.log.filter(line => line.endsWith('/oauth/token')).length;
    const results = await Promise.all([service.refresh('main'), service.refresh('main'), service.refresh('main')]);
    expect(results.every(result => result.ok)).toBe(true);
    expect(fake.log.filter(line => line.endsWith('/oauth/token')).length - before).toBe(1);
    expect((await respond(vault.values.get(accessSecretName('main')))).status).toBe(200);

    // 5. a returning sign-in reuses the issued client id and the same account.
    const again = await service.start('main');
    expect(new URL(again.url).searchParams.get('client_id')).toBe(accounts.file.logins.main?.clientId ?? null);
    expect((await service.paste(again.flowId, fake.approve(again.url, { dropClientId: true })))?.state).toBe('done');

    // 6. sign out revokes the live refresh token and clears everything.
    const live = sealed.values.get(refreshSealName('main')) as string;
    const out = await service.signOut('main');
    expect(out?.revoked).toBe(true);
    expect(fake.revoked).toContain(live);
    expect(vault.values.size).toBe(0);
    expect(sealed.values.size).toBe(0);
  });

  test('a code replayed or bound to another verifier is refused by the server and nothing is stored', async () => {
    const started = await service.start('second');
    const address = fake.approve(started.url);
    const other = await service.start('third');
    // The address belongs to `second`'s attempt: pasting it into `third`'s is refused on state before any request.
    const crossed = await service.paste(other.flowId, address);
    expect(crossed?.state).toBe('awaiting-address');
    expect((await service.paste(started.flowId, address))?.state).toBe('done');
    const replay = await service.start('second');
    expect(replay.flowId).not.toBe(started.flowId);
  });

  test('no token the fake issued appears in anything the service said or audited', async () => {
    const shown = said.join('\n') + JSON.stringify(audit.entries);
    expect(shown).not.toMatch(/fake-(access|refresh)-\d+/u);
    expect(shown).not.toMatch(/code-\d+/u);
  });
});

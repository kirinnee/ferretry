import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type MintedValueReader, type SecretName, SecretNameSchema } from '@ferretry/core-vault/contract';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { globalFetch, state } from '@ferretry/kernel/host';
import {
  CHATGPT_ACCOUNTS,
  CHATGPT_TOKENS,
  EMPTY_ACCOUNTS,
  accessSecretName,
  idSealName,
  refreshSealName,
} from '../../contract/index.ts';
import { webCrypto } from '../../daemon/adapters/crypto.ts';
import { FetchHttp } from '../../daemon/adapters/http.ts';
import { sealedTokens } from '../../daemon/adapters/sealed.ts';
import { StateAccounts } from '../../daemon/adapters/state.ts';
import { vaultAccess } from '../../daemon/adapters/vault-access.ts';
import { ChatgptSignIn } from '../../daemon/lib/service.ts';
import manifest from '../../manifest.ts';
import { FakeOpenAI } from '../support/fake-openai.ts';
import { FakeClock, Recorder, makeKeys } from '../support/world.ts';

const homes: string[] = [];
const servers: ReturnType<typeof Bun.serve>[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function disk() {
  const home = await mkdtemp(join(tmpdir(), 'fy-chatgpt-adapters-'));
  homes.push(home);
  const port = state.createStatePort({
    home,
    pluginId: manifest.id,
    files: [CHATGPT_ACCOUNTS, CHATGPT_TOKENS.state],
    fs: state.createNodeHostFs(),
  });
  return { home, port, folder: join(home, 'state', manifest.id), accounts: new StateAccounts(port) };
}

// The provider is an outside contract boundary: the ChatGPT adapters stay real. Extend the
// contract fake with the optional reader this plugin is handed for tokens it minted.
class ReadingVault extends FakeVault implements MintedValueReader {
  private readonly minted = new Map<SecretName, string>();

  override async put(name: SecretName, value: string): Promise<void> {
    await super.put(name, value);
    this.minted.set(name, value);
  }

  override async remove(name: SecretName): Promise<boolean> {
    const removed = await super.remove(name);
    this.minted.delete(name);
    return removed;
  }

  async mintedValue(name: SecretName): Promise<string | undefined> {
    return this.minted.get(name);
  }
}

function serve(handle: (request: Request) => Response | Promise<Response>): string {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 30, fetch: handle });
  servers.push(server);
  return server.url.origin;
}

describe('FetchHttp over real loopback sockets', () => {
  test('forwards a form and headers, preserves refusal statuses, and never follows redirects', async () => {
    const seen: string[] = [];
    const origin = serve(async request => {
      const path = new URL(request.url).pathname;
      seen.push(path);
      if (path === '/form') {
        expect(request.method).toBe('POST');
        expect(request.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
        expect(await request.text()).toBe('grant_type=refresh_token&refresh_token=fixture-refresh');
        return new Response('refused', { status: 401 });
      }
      if (path === '/redirect')
        return new Response('redirect refused', { status: 307, headers: { location: '/target' } });
      if (path === '/empty') return new Response(null, { status: 204 });
      return new Response('unavailable', { status: 503 });
    });
    const http = new FetchHttp(globalFetch());
    expect(
      await http.request({
        method: 'POST',
        url: `${origin}/form`,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=refresh_token&refresh_token=fixture-refresh',
      }),
    ).toEqual({ status: 401, text: 'refused' });
    expect(await http.request({ method: 'GET', url: `${origin}/redirect` })).toEqual({
      status: 307,
      text: 'redirect refused',
    });
    expect(await http.request({ method: 'GET', url: `${origin}/empty` })).toEqual({ status: 204, text: '' });
    expect(await http.request({ method: 'GET', url: `${origin}/down` })).toEqual({ status: 503, text: 'unavailable' });
    expect(seen).toEqual(['/form', '/redirect', '/empty', '/down']);
  });

  test('assembles UTF-8 chunks up to the byte cap and refuses an oversized streamed response', async () => {
    const limit = 256 * 1024;
    const text = 'é'.repeat(limit / 2);
    const bytes = new TextEncoder().encode(text);
    const origin = serve(
      request =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              // Split a multibyte character across writes; decoding each chunk separately would corrupt it.
              controller.enqueue(bytes.slice(0, 1));
              controller.enqueue(bytes.slice(1));
              if (new URL(request.url).pathname === '/large') controller.enqueue(new Uint8Array([65]));
              controller.close();
            },
          }),
        ),
    );
    const http = new FetchHttp(globalFetch());
    expect(await http.request({ method: 'GET', url: `${origin}/boundary` })).toEqual({ status: 200, text });
    await expect(http.request({ method: 'GET', url: `${origin}/large` })).rejects.toMatchObject({
      name: 'Unreachable',
      reason: 'RESPONSE_TOO_LARGE',
      message: 'network error: RESPONSE_TOO_LARGE',
    });
  });

  test('a refused connection and an invalid address expose short codes without request contents', async () => {
    const origin = serve(() => new Response('unused'));
    await servers.pop()?.stop(true);
    const http = new FetchHttp(globalFetch());
    await expect(http.request({ method: 'GET', url: `${origin}/fixture-private-address` })).rejects.toMatchObject({
      name: 'Unreachable',
      reason: 'ECONNREFUSED',
      message: 'network error: ECONNREFUSED',
    });
    await expect(http.request({ method: 'GET', url: 'fixture-private-invalid-address' })).rejects.toMatchObject({
      name: 'Unreachable',
      reason: 'ERR_INVALID_URL',
      message: 'network error: ERR_INVALID_URL',
    });
  });

  test('a server that never sends headers is stopped by the request deadline (injected short, real socket and real abort)', async () => {
    const pending = Promise.withResolvers<Response>();
    let received = false;
    const origin = serve(() => {
      received = true;
      return pending.promise;
    });
    try {
      await expect(new FetchHttp(globalFetch(), 300).request({ method: 'GET', url: origin })).rejects.toMatchObject({
        name: 'Unreachable',
        reason: 'TIMEOUT',
        message: 'network error: TIMEOUT',
      });
      expect(received).toBe(true);
    } finally {
      pending.resolve(new Response('too late'));
    }
  }, 20_000);
});

describe('StateAccounts on a real temporary disk', () => {
  test('a missing document is empty; queued updates preserve each other and survive reopening with private modes', async () => {
    const world = await disk();
    expect(await world.accounts.read()).toEqual(EMPTY_ACCOUNTS);
    await world.accounts.update(current => ({ ...current, hostId: 'host' }));
    const observed: (string | undefined)[] = [];
    const updates = ['first', 'second'].map(suffix =>
      world.accounts.update(current => {
        observed.push(current.hostId);
        return { ...current, hostId: `${current.hostId}-${suffix}` };
      }),
    );
    const results = await Promise.all(updates);
    expect(observed).toEqual(['host', 'host-first']);
    expect(results.map(result => result.hostId)).toEqual(['host-first', 'host-first-second']);
    expect(await new StateAccounts(world.port).read()).toEqual({ hostId: 'host-first-second', logins: {} });
    expect((await stat(join(world.folder, 'accounts.json'))).mode & 0o777).toBe(0o600);
    expect((await stat(world.folder)).mode & 0o777).toBe(0o700);
    expect(await readdir(world.folder)).toEqual(['accounts.json']);
    expect(JSON.parse(await readFile(join(world.folder, 'accounts.json'), 'utf8'))).toEqual({
      format: 1,
      hostId: 'host-first-second',
      logins: {},
    });
  });

  test('a rejected transform or schema write leaves the old document intact and the update queue usable', async () => {
    const { accounts, folder } = await disk();
    await accounts.update(current => ({ ...current, hostId: 'original' }));
    const path = join(folder, 'accounts.json');
    const before = await readFile(path, 'utf8');
    await expect(
      accounts.update(() => {
        throw new Error('cancelled update');
      }),
    ).rejects.toThrow('cancelled update');
    expect(await readFile(path, 'utf8')).toBe(before);
    await expect(accounts.update(current => ({ ...current, hostId: 'x'.repeat(81) }))).rejects.toThrow('schema');
    expect(await readFile(path, 'utf8')).toBe(before);
    await accounts.update(current => ({ ...current, hostId: `${current.hostId}-recovered` }));
    expect((await accounts.read()).hostId).toBe('original-recovered');
  });

  test('damaged JSON, wrong formats, and wrong shapes raise without erasing the file; repair restores updates', async () => {
    const { accounts, folder } = await disk();
    await accounts.update(() => EMPTY_ACCOUNTS);
    const path = join(folder, 'accounts.json');
    for (const damaged of ['{', '{"format":2,"logins":{}}', '{"format":1,"logins":[]}']) {
      await writeFile(path, damaged);
      await expect(accounts.read()).rejects.toThrow('accounts.json is not a document this daemon can read');
      await expect(accounts.update(() => EMPTY_ACCOUNTS)).rejects.toThrow(
        'accounts.json is not a document this daemon can read',
      );
      expect(await readFile(path, 'utf8')).toBe(damaged);
    }
    await writeFile(path, '{"format":1,"logins":{}}');
    await accounts.update(current => ({ ...current, hostId: 'repaired' }));
    expect((await accounts.read()).hostId).toBe('repaired');
  });
});

describe('sign-in through real adapters with Vault provider contract fakes', () => {
  test('signs in, reopens, rotates and revokes tokens without putting tokens in account state or output', async () => {
    const world = await disk();
    const clock = new FakeClock();
    const fake = new FakeOpenAI(await makeKeys());
    servers.push(fake.server);
    fake.nowMs = clock.nowMs();
    const network = globalFetch();
    const http = new FetchHttp({
      request: async (url, init) =>
        await network.request(String(url).replace(/^https:\/\/(?:auth|api)\.openai\.com/u, fake.origin), init),
    });
    const access = vaultAccess(new ReadingVault());
    const sealedApi = new FakeSealedDocuments();
    const sealed = sealedTokens(sealedApi, world.port);
    const said: string[] = [];
    const audit = new Recorder();
    const service = new ChatgptSignIn({
      http,
      crypto: webCrypto,
      clock,
      accounts: world.accounts,
      sealed,
      access,
      audit,
      say: {
        info: (message, fields) => said.push(`${message} ${JSON.stringify(fields ?? {})}`),
        warn: (message, fields) => said.push(`${message} ${JSON.stringify(fields ?? {})}`),
      },
      sleep: async () => undefined,
    });
    const started = await service.start('main');
    expect((await service.paste(started.flowId, fake.approve(started.url)))?.state).toBe('done');
    const first = await access.read?.(accessSecretName('main'));
    const refresh = await sealed.get(refreshSealName('main'));
    const identity = await sealed.get(idSealName('main'));
    expect(first).toMatch(/^fake-access-/u);
    expect(refresh).toMatch(/^fake-refresh-/u);
    expect(identity?.split('.')).toHaveLength(3);
    expect((await world.accounts.read()).hostId).toMatch(/^urn:uuid:[0-9a-f-]{36}$/u);

    const reopened = sealedTokens(sealedApi, world.port);
    expect(await reopened.get(refreshSealName('main'))).toBe(refresh);
    expect(await reopened.get('refresh:missing')).toBeUndefined();
    const other = sealedTokens(sealedApi, (await disk()).port);
    expect(await other.get(refreshSealName('main'))).toBeUndefined();
    const accountsText = await readFile(join(world.folder, 'accounts.json'), 'utf8');
    for (const token of [first, refresh, identity]) {
      expect(token).toBeDefined();
      expect(accountsText + said.join('\n') + JSON.stringify(audit.entries)).not.toContain(token as string);
    }

    clock.ms += 56 * 60_000;
    fake.nowMs = clock.nowMs();
    expect((await service.refresh('main')).ok).toBe(true);
    expect(await access.read?.(accessSecretName('main'))).not.toBe(first);
    expect(await reopened.get(refreshSealName('main'))).not.toBe(refresh);
    expect(fake.refreshTokens.get(refresh as string)?.live).toBe(false);
    expect((await service.renewed('main')).ok).toBe(true);
    expect((await service.signOut('main'))?.revoked).toBe(true);
    expect(await access.read?.(accessSecretName('main'))).toBeUndefined();
    expect(await access.remove(accessSecretName('main'))).toBe(false);
    expect(await reopened.get(refreshSealName('main'))).toBeUndefined();
    expect(await reopened.get(idSealName('main'))).toBeUndefined();
    expect(await reopened.remove(refreshSealName('main'))).toBe(false);
    expect((await new StateAccounts(world.port).read()).logins.main?.status).toBe('signed-out');
  });

  test('Vault access without a minted-value reader still writes and removes, and invalid names are refused', async () => {
    const core = new FakeVault();
    const access = vaultAccess(core);
    expect(access.read).toBeUndefined();
    const name = accessSecretName('fixture');
    await access.put(name, 'fixture-access-token');
    expect(await core.has(SecretNameSchema.parse(name))).toBe(true);
    expect(await access.remove(name)).toBe(true);
    expect(await access.remove(name)).toBe(false);
    await expect(access.put('invalid name', 'fixture-value')).rejects.toThrow();
    await expect(access.remove('invalid name')).rejects.toThrow();
    const own = vaultAccess(new ReadingVault());
    await expect(own.read?.('invalid name')).rejects.toThrow();
  });
});

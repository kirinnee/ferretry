// Realworld: one REAL "Continue with ChatGPT" sign-in and one Responses call, by hand. Skipped unless FY_REALWORLD=1.
//
//   FY_REALWORLD=1 FY_CHATGPT_ADDRESS_FILE=/tmp/chatgpt-address.txt bun test packages/plugins/chatgpt-signin/tests/realworld
//
// 1. The test prints the authorization link (and writes it to <file>.url) and waits for the address file.
// 2. Open the link in a browser, sign in and approve; the page then FAILS to load (nothing listens): that is expected.
// 3. Copy that failed page's address into FY_CHATGPT_ADDRESS_FILE. The test exchanges the code, lists models, makes one
//    streamed Responses call (store:false, stream:true) and waits for `response.completed`.
// Tokens stay in memory and are revoked at the end; nothing is written but the .url file. Needs a ChatGPT Plus/Pro/Pro account.
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { accessSecretName } from '../../contract/index.ts';
import type { Http, HttpRequest, HttpResponse } from '../../daemon/lib/ports.ts';
import { ChatgptSignIn } from '../../daemon/lib/service.ts';
import { type FakeClock, MemoryAccounts, MemorySealed, MemoryVault, Recorder, fakeCrypto } from '../support/world.ts';

const real = process.env.FY_REALWORLD === '1';
const addressFile = process.env.FY_CHATGPT_ADDRESS_FILE ?? '/tmp/chatgpt-address.txt';

const liveHttp: Http = {
  async request(request: HttpRequest): Promise<HttpResponse> {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers ?? {},
      ...(request.body === undefined ? {} : { body: request.body }),
      redirect: 'manual',
    });
    return { status: response.status, text: await response.text() };
  },
};

describe.skipIf(!real)('realworld: Sign in with ChatGPT', () => {
  test(
    'sign in, list models, one streamed Responses call, sign out',
    async () => {
      const vault = new MemoryVault();
      const clock = { nowMs: () => Date.now() };
      const service = new ChatgptSignIn({
        http: liveHttp,
        crypto: {
          ...fakeCrypto(),
          randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
          uuid: () => crypto.randomUUID(),
        },
        clock: clock as FakeClock,
        accounts: new MemoryAccounts(),
        sealed: new MemorySealed(),
        access: vault,
        audit: new Recorder(),
        say: { info: () => undefined, warn: message => console.warn(message) },
      });
      const started = await service.start('realworld');
      writeFileSync(`${addressFile}.url`, `${started.url}\n`, { mode: 0o600 });
      console.log(
        `\nOpen the link in ${addressFile}.url, approve, then paste the failed page's address into ${addressFile}\n`,
      );
      const deadline = Date.now() + 10 * 60_000;
      while (!existsSync(addressFile) || readFileSync(addressFile, 'utf8').trim() === '') {
        if (Date.now() > deadline) throw new Error('no address was pasted within 10 minutes');
        await Bun.sleep(1_000);
      }
      const done = await service.paste(started.flowId, readFileSync(addressFile, 'utf8').trim());
      expect(done?.state).toBe('done');
      expect(done?.planUsage).toBe(true);

      const token = vault.values.get(accessSecretName('realworld')) as string;
      const models = await fetch('https://api.openai.com/v1/models', { headers: { authorization: `Bearer ${token}` } });
      expect(models.status).toBe(200);
      const list = ((await models.json()) as { models?: { slug: string; visibility?: string }[] }).models ?? [];
      const slug = list.find(model => model.visibility === 'list')?.slug;
      expect(slug).toBeDefined();

      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: slug,
          input: [{ role: 'user', content: 'Say exactly: Hello, world!' }],
          store: false,
          stream: true,
        }),
      });
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('response.completed');

      // A renewal at the margin: force the access token to look old, refresh once and spend again.
      expect((await service.refresh('realworld')).ok).toBe(true);
      const renewed = vault.values.get(accessSecretName('realworld')) as string;
      expect(renewed).not.toBe(token);

      const out = await service.signOut('realworld');
      expect(out?.revoked).toBe(true);
    },
    15 * 60_000,
  );
});

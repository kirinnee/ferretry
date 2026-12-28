import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A key is put into a ferret's CLI at launch. When the stored key changed, the ferret kept the old one, its provider refused
 * every call and the page said only "Working"; nothing marked it for the restart that cures it. Real daemon, real start.
 */
const KEY = 'STUDIO_KEY';
let daemon: FreshDaemon;

const ok = async (method: string, route: string, body?: unknown, status = 200) => {
  const answer = await daemon.call(method, route, body);
  expect(answer.status, `${route} ${answer.text}\n${daemon.logs().slice(-3000)}`).toBe(status);
  return answer.json;
};
const store = async (name: string, value: string) => await ok('POST', '/v1/secrets', { name, value });
const outdated = async () =>
  (await ok('GET', '/v1/restarts')).outdated.map((ferret: { id: string; reasons: unknown }) => [
    ferret.id,
    ferret.reasons,
  ]);
const idle = async (id: string) => {
  for (const until = Date.now() + 90_000; Date.now() < until; await Bun.sleep(300))
    if ((await ok('GET', `/v1/ferrets/${id}`)).state === 'idle') return;
  throw new Error(`the ferret never became idle: ${daemon.logs().slice(-3000)}`);
};

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await store(KEY, 'made-up-old');
  const change = await ok('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id: 'studio',
    harness: 'claude-code',
    store: 'environment',
    env: {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
      ANTHROPIC_MODEL: 'made-up',
      ANTHROPIC_AUTH_TOKEN: `\${secret:${KEY}}`,
      ANTHROPIC_API_KEY: '',
    },
  });
  await ok('POST', `/v1/logins/changes/${change.id as string}/apply`, {});
});

afterAll(async () => {
  await daemon?.stop();
});

it('marks a running ferret when the key of its login changes, and a restart cures it', async () => {
  const runtime = (await ok('GET', '/v1/runtimes')).runtimes.find(
    (one: { credential: { id: string } }) => one.credential.id === 'studio',
  ).name as string;
  const { id } = await ok('POST', '/v1/ferrets', { folder: daemon.project, runtime, mode: 'interactive' }, 201);
  await idle(id);
  expect(await outdated()).toEqual([]);

  await store('SOMETHING_ELSE', 'made-up-other');
  expect(await outdated()).toEqual([]);

  await store(KEY, 'made-up-new');
  expect(await outdated()).toEqual([[id, [{ kind: 'login', words: 'the key of studio changed' }]]]);
  // The login's page finds its own ferrets by this.
  expect((await ok('GET', '/v1/ferrets')).find((one: { id: string }) => one.id === id)?.login).toBe('studio');

  await ok('POST', '/v1/restarts', { scope: 'ids', ids: [id] });
  await idle(id);
  expect(await outdated()).toEqual([]);
});

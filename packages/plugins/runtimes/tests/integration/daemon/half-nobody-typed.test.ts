import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';
import { rig } from '../support/bad-login-rig.ts';

setDefaultTimeout(240_000);

/**
 * A login of one maker for two tools, and then another address typed for ONE of them. The other tool's running ferret is not touched; a
 * restart of it is refused with one sentence BEFORE its terminal is let go; no wrapper keeps the key; the login file stays as written.
 * Real daemon, real start of a stand-in `claude`; invented key and addresses.
 */
const KEY = 'DEEPSEEK_API_KEY';
const SENTENCE =
  "Claude Code uses DeepSeek's own address, this login uses another one, so it gets no key. To use it there too, give its part a key of its own.";
const FILE = 'logins/ds.yaml';
let daemon: FreshDaemon;
const t = rig(() => daemon);

const ok = async (method: string, route: string, body?: unknown, status = 200) => {
  const answer = await daemon.call(method, route, body);
  expect(answer.status, `${route} ${answer.text}\n${daemon.logs().slice(-3000)}`).toBe(status);
  return answer.json;
};
const stateOf = async (id: string): Promise<string> => (await ok('GET', `/v1/ferrets/${id}`)).state;
const text = async (): Promise<string> => (await t.file(FILE)).json.text;
/** The wrappers and their list that hand out the key, which they do by its name, by their path under the daemon's home. */
const withKey = async (): Promise<string[]> => (await t.holding(KEY)).filter(file => file.startsWith('fleet/'));

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await ok('POST', '/v1/secrets', { name: KEY, value: 'made-up-key' });
  const change = await ok('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id: 'ds',
    harness: 'claude-code',
    store: 'environment',
    preset: 'deepseek',
    env: {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: `\${secret:${KEY}}`,
      [KEY]: `\${secret:${KEY}}`,
    },
  });
  await ok('POST', `/v1/logins/changes/${change.id as string}/apply`, {});
});

afterAll(async () => {
  await daemon?.stop();
});

it('refuses the restart of a running ferret with one sentence and leaves it running; no wrapper has the key after it', async () => {
  const runtime = (await ok('GET', '/v1/runtimes')).runtimes.find(
    (one: { credential: { id: string } }) => one.credential.id === 'ds',
  ).name as string;
  const { id } = await ok('POST', '/v1/ferrets', { folder: daemon.project, runtime, mode: 'interactive' }, 201);
  const idle = async (): Promise<string> =>
    await t.eventually(
      () => stateOf(id),
      state => state === 'idle',
    );
  expect(await idle()).toBe('idle');
  expect(await withKey()).not.toEqual([]);

  const moved = (await text()).replace('https://api.deepseek.com/\n', 'https://gateway.example.test/v1\n');
  expect(moved).toContain('gateway.example.test');
  await t.put(FILE, moved);
  expect(await t.eventually(withKey, files => files.length === 0)).toEqual([]);

  // The restart waits and the ferret runs on, never started again; why is in its history, once.
  const restart = await ok('POST', '/v1/restarts', { scope: 'ids', ids: [id] });
  expect(restart).toMatchObject({ restarted: [], failed: [], queued: [{ id, reason: 'blocked' }] });
  const history = (await daemon.call('GET', `/v1/ferrets/${id}/events`)).text;
  expect(history).toContain('session.restart_blocked');
  expect(history).toContain(SENTENCE);
  expect((await ok('GET', `/v1/ferrets/${id}`)).launchCount).toBe(1);
  expect(await stateOf(id)).toBe('idle');

  const another = await daemon.call('POST', '/v1/ferrets', { folder: daemon.project, runtime, mode: 'interactive' });
  expect(another.status).toBeGreaterThanOrEqual(400);
  expect(another.text).toContain(SENTENCE);

  await daemon.restart();
  expect(await idle()).toBe('idle');
  expect(await withKey()).toEqual([]);
  expect(await text()).toBe(moved);
});

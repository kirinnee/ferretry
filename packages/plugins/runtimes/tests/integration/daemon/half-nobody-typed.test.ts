import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';
import { rig } from '../support/bad-login-rig.ts';

setDefaultTimeout(240_000);

/**
 * A login of one maker for two tools, and then another address typed for ONE of them. The other tool's running ferret is not touched; a
 * restart of it is refused with one sentence BEFORE its terminal is let go; no wrapper keeps the key; the login file stays as written.
 * Then the press that sets the tool up with a key of its own: the ferret that waited starts again by itself, with that key and no other.
 * Real daemon, real start of a stand-in `claude`; invented keys and addresses.
 */
const KEY = 'DEEPSEEK_API_KEY';
const OWN_KEY = 'DEEPSEEK_API_KEY_2';
const TAKEN_KEY = 'DEEPSEEK_API_KEY_3';
const WORK_KEY = 'DEEPSEEK_API_KEY_WORK';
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
/**
 * A login's models are published a moment AFTER the login is saved. Until then a start is refused with "try again in a moment", so this tries
 * again, as a person would; any other refusal is the row's own red.
 */
const startedOn = async (runtime: string): Promise<string> => {
  const answer = await t.eventually(
    async () => await daemon.call('POST', '/v1/ferrets', { folder: daemon.project, runtime, mode: 'interactive' }),
    one => !one.text.includes('its models are not ready yet'),
  );
  expect(answer.status, `${answer.text}\n${daemon.logs().slice(-3000)}`).toBe(201);
  return answer.json.id as string;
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
  const id = await startedOn(runtime);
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

it('set up with a key of its own in one write, the waiting ferret starts again by itself, and only that key is in its wrapper', async () => {
  const before = await text();
  const change = { kind: 'login.half', id: 'ds', half: 'claude' };
  const login = (await ok('GET', '/v1/logins')).logins.find((one: { id: string }) => one.id === 'ds');
  expect(login.environment.resting).toEqual([SENTENCE]);
  expect(login.environment.restingParts).toMatchObject([{ half: 'claude', keys: [KEY], place: 'api.deepseek.com' }]);
  // The Test of the tool that gets none: the sentence, and nothing is sent.
  expect(await ok('POST', '/v1/logins/ds/test', { half: 'claude', allowInference: true })).toMatchObject({
    code: 'not_testable',
    message: SENTENCE,
    spent: 'nothing',
  });

  // The daemon refuses what would only rest again, whoever asks, and the file stays.
  const own = { address: 'https://api.deepseek.com/anthropic', keys: [KEY] };
  const refusals = [
    [{ secret: KEY }, SENTENCE],
    [own, 'Choose \\"At DeepSeek, with a key of its own\\"'],
  ] as const;
  for (const [choice, why] of refusals) {
    const refused = await daemon.call('POST', '/v1/logins/changes', { ...change, choice });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.text).toContain(why);
  }
  const save = async (secret: string, key: string) => {
    const staged = await ok('POST', '/v1/logins/changes', { ...change, choice: { secret, fresh: true } });
    expect(staged.consequences.join(' ')).toContain(`Claude Code will send ${secret} to api.deepseek.com.`);
    return await daemon.call('POST', `/v1/logins/changes/${staged.id as string}/apply`, { key });
  };
  const names = async (): Promise<string[]> =>
    (await ok('GET', '/v1/secrets')).secrets.map((secret: { name: string }) => secret.name);
  // A name that is taken: the older key stays, no login names it.
  await ok('POST', '/v1/secrets', { name: TAKEN_KEY, value: 'an-older-made-up-key', onlyNew: true });
  const taken = await save(TAKEN_KEY, 'made-up-key-of-its-own');
  expect(taken.status).toBe(409);
  expect(taken.text).toContain('in the secret store already');
  expect(await text()).toBe(before);

  const [ferret] = (await ok('GET', '/v1/ferrets')) as { id: string }[];
  const id = ferret?.id as string;
  const restart = await ok('POST', '/v1/restarts', { scope: 'ids', ids: [id] });
  expect(restart.queued).toMatchObject([{ id, reason: 'blocked' }]);
  const launched = (await ok('GET', `/v1/ferrets/${id}`)).launchCount as number;

  const saved = await save(OWN_KEY, 'made-up-key-of-its-own');
  expect(saved.json).toEqual({ outcome: 'applied' });
  expect(saved.text).not.toContain('made-up-key-of-its-own');
  expect((await names()).toSorted()).toEqual([KEY, OWN_KEY, TAKEN_KEY].toSorted());

  expect(
    await t.eventually(
      async () => (await ok('GET', `/v1/ferrets/${id}`)).launchCount as number,
      count => count > launched,
    ),
  ).toBe(launched + 1);
  expect(await text()).toContain('gateway.example.test');
  expect(await text()).toContain(OWN_KEY);
  expect((await t.holding(OWN_KEY)).filter(file => file.startsWith('fleet/'))).not.toEqual([]);
  const after = (await ok('GET', '/v1/logins')).logins.find((one: { id: string }) => one.id === 'ds');
  expect(after.environment.resting).toBeUndefined();
  expect(after.environment.restingParts).toBeUndefined();
  expect(after.environment.missingSecrets).toEqual([]);

  // The same choice with a key that was saved before: no login uses it yet, and it is taken. One nobody saved is not.
  await t.put(FILE, before);
  const chosen = { ...change, choice: { secret: WORK_KEY } };
  const nobody = await daemon.call('POST', '/v1/logins/changes', chosen);
  expect(nobody.status).toBe(409);
  expect(nobody.text).toContain(`No key is saved as ${WORK_KEY} on this machine`);
  await ok('POST', '/v1/secrets', { name: WORK_KEY, value: 'made-up-key-saved-before', onlyNew: true });
  const picked = await ok('POST', '/v1/logins/changes', chosen);
  expect(await ok('POST', `/v1/logins/changes/${picked.id as string}/apply`, {})).toEqual({ outcome: 'applied' });
  expect(await text()).toContain(WORK_KEY);
});

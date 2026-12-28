import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * WHAT MAKES A FERRET GO ON AFTER ITS LOGIN ENDED (SIT), on a real daemon with the repository's stand-in `claude` and a made-up login:
 * its own file says that the sign-in ended, one ferret still runs and one has died of it. The login is signed in again through the
 * daemon's own flow and the ferrets go on through the calls of the chat's card. It also proves the promises the card makes: nobody but the person signs in, the code is found nowhere afterwards, and a restart never leaves two tools running.
 */
const LOGIN = 'claude-work';
const CODE = 'MADEUPCODE7731#MADEUPSTATE7731';
const MESSAGE = 'The login claude-work is signed in again. Go on from where you stopped.';

let daemon: FreshDaemon;
let running = '';
let died = '';
let loginFile = '';

const ok = async (method: string, route: string, body?: unknown, requestId?: string) => {
  const answer = await daemon.call(method, route, body, requestId);
  expect(answer.status, `${method} ${route} ${answer.text}\n${daemon.logs().slice(-3000)}`).toBeLessThan(300);
  return answer.json;
};
const until = async <T>(what: string, read: () => Promise<T | undefined | false>, ms = 90_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`never happened: ${what}\n${daemon.logs().slice(-3000)}`);
    await Bun.sleep(300);
  }
};
const ferret = async (id: string) => await ok('GET', `/v1/ferrets/${id}`);
const login = async () =>
  ((await ok('GET', '/v1/logins')).logins as { id: string; status: { word: string }; ended?: unknown }[]).find(
    each => each.id === LOGIN,
  );
/** The process of each terminal of `id` on the daemon's own tmux server. */
const tools = async (id: string): Promise<number[]> => {
  const child = Bun.spawn(
    [
      'tmux',
      '-S',
      path.join(daemon.home, 'state/terminals/tmux.sock'),
      'list-panes',
      '-a',
      '-F',
      '#{session_name} #{pane_pid} #{pane_dead}',
    ],
    { stdout: 'pipe', stderr: 'ignore' },
  );
  return (await new Response(child.stdout).text())
    .split('\n')
    .filter(line => line.includes(id) && line.endsWith(' 0'))
    .map(line => Number(line.split(' ').at(-2)));
};
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Every file of the machine, with its bytes: the ferrets' records, transcripts, logs, databases and homes. */
const files = async function* (): AsyncGenerator<readonly [string, Buffer]> {
  for await (const file of new Bun.Glob('**/*').scan({
    cwd: daemon.root,
    dot: true,
    onlyFiles: true,
    followSymlinks: false,
  }))
    yield [file, await readFile(path.join(daemon.root, file)).catch(() => Buffer.alloc(0))];
};
/** Whether a line of a transcript is `text` told to the tool: the words themselves, or the pointer to the file that holds them. */
const tells = async (line: string, text: string): Promise<boolean> => {
  if (!line.includes('"type":"user"')) return false;
  const pointed = /Read the file (\/\S+\.md)/u.exec(line)?.[1];
  return line.includes(text) || (pointed !== undefined && (await readFile(pointed, 'utf8')).includes(text));
};
/** How often the ferrets' tools were told `text`, counted in the transcripts the stand-in writes. */
const told = async (text: string): Promise<number> => {
  let count = 0;
  const seen = new Set<string>();
  for await (const [file, bytes] of files()) {
    if (!file.endsWith('.jsonl') || !file.includes('/projects/')) continue;
    for (const line of bytes.toString('utf8').split('\n')) {
      if (seen.has(line) || !(await tells(line, text))) continue;
      seen.add(line);
      count += 1;
    }
  }
  return count;
};
const signIn = async (code: string): Promise<void> => {
  const started = await ok('POST', '/v1/logins/sign-in', { loginId: LOGIN });
  const flow = `/v1/logins/sign-in/${started.flowId as string}`;
  const reaches = async (state: string): Promise<true | undefined> => {
    const read = await ok('GET', flow);
    expect(read.state, read.reason).not.toBe('failed');
    return read.state === state ? true : undefined;
  };
  await until('the sign-in page', async () => await reaches('awaiting-code'));
  const sent = await ok('POST', flow, { code });
  expect(sent.outcome, JSON.stringify(sent)).toBe('accepted');
  await until('the sign-in', async () => await reaches('complete'), 30_000);
};
/**
 * The card's three ways to go on, call by call (Logins' `ferret-login-api.ts`, whose own tests pin these bodies), pressed on
 * TWO DEVICES AT ONCE: both work the ids out from the ferret, the login and its sign-in counter, so they press the same thing.
 */
const press = async (id: string, way: 'message' | 'resume' | 'restart'): Promise<void> => {
  const { launchCount } = await ferret(id);
  const { signInCounter } = (await login()) as { signInCounter?: number };
  // The login was signed in twice here: that is the number of this recovery.
  expect(signInCounter).toBe(2);
  const stand = `go-on-${id}-${LOGIN}-${String(signInCounter)}${way === 'restart' ? `-again${String(launchCount)}` : ''}`;
  const device = async (): Promise<void> => {
    if (way === 'resume') {
      await ok('POST', `/v1/ferrets/${id}/resume`, { message: MESSAGE }, stand);
      return;
    }
    if (way === 'restart') {
      const answer = await ok('POST', '/v1/restarts', { scope: 'ids', ids: [id], when: 'now' }, `${stand}-restart`);
      expect(answer).toMatchObject({ restarted: [{ id }], queued: [], failed: [] });
    }
    const sendId = way === 'restart' ? `${stand}-restarted` : stand;
    await ok('POST', `/v1/ferrets/${id}/send`, { message: MESSAGE, sendId }, sendId);
  };
  await Promise.all([device(), device()]);
  // The count the card reads to know that its restart is done: one more, however many devices asked.
  expect((await ferret(id)).launchCount).toBe((launchCount ?? 0) + (way === 'message' ? 0 : 1));
};
const start = async (): Promise<string> => {
  const made = await ok('POST', '/v1/ferrets', {
    folder: daemon.project,
    harness: 'claude-code',
    mode: 'interactive',
    runtime: 'work',
  });
  await until('the ferret is ready', async () => (await ferret(made.id)).state === 'idle');
  return made.id as string;
};

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true, backgroundDelaySeconds: 0 });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  await until('the limits are off', async () => {
    const pending = ((await ok('GET', '/v1/config/status')).pending ?? []) as { path: string; etag: string }[];
    const held = pending.filter(item => item.path.startsWith('limits'));
    for (const item of held) await ok('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
    return held.length > 0;
  });
  const applied = async (change: unknown) => {
    const staged = await ok('POST', '/v1/runtimes/proposals', { change });
    await ok('POST', `/v1/runtimes/proposals/${staged.id as string}/apply`, {});
  };
  await applied({ kind: 'setup.import', include: ['claude-code'] });
  const added = await ok('POST', '/v1/logins/changes', { kind: 'login.add', id: LOGIN, harness: 'claude-code' });
  await ok('POST', `/v1/logins/changes/${added.id as string}/apply`, {});
  await signIn('first-code#first-state');
  await applied({
    kind: 'runtime.put',
    name: 'work',
    credential: LOGIN,
    profile: 'claude-starter',
    create: true,
    addAnother: true,
  });
  running = await start();
  died = await start();
  // The login's own file, as Claude Code leaves it when the server says that the sign-in is over.
  for await (const [file, bytes] of files())
    if (file.startsWith('fy-home/') && file.endsWith('.credentials.json') && bytes.includes('fake-e2e-access'))
      loginFile = path.join(daemon.root, file);
  expect(loginFile).not.toBe('');
  await writeFile(
    loginFile,
    JSON.stringify({
      claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit', scopes: [] },
    }),
    { mode: 0o600 },
  );
  await until('the daemon knows that it ended', async () => (await login())?.ended !== undefined, 120_000);
  const [pid] = await tools(died);
  process.kill(pid as number, 'SIGKILL');
  await until('it is read as stopped', async () => (await ferret(died)).state === 'stopped');
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a ferret whose login ended (SIT)', () => {
  it('is known by its login, running or stopped, and can not be started before the sign-in', async () => {
    expect((await login())?.status.word).toBe('needs_sign_in');
    expect((await ferret(running)).state).toBe('idle');
    expect((await ferret(died)).cause).toEqual({ kind: 'login_ended' });
    const early = await daemon.call('POST', `/v1/ferrets/${died}/resume`, { message: MESSAGE });
    expect(early.status, early.text).toBeGreaterThanOrEqual(400);
    expect(early.text).toContain('Login claude-work needs sign-in');
    expect(await told(MESSAGE)).toBe(0);
    expect(await tools(died)).toEqual([]);
  });

  it('is signed in by the person only: its own credential is refused at every step of the sign-in and at the key box', async () => {
    // The credential it was started with, read where only its own tool has it.
    const [pid] = await tools(running);
    const environment = await readFile(`/proc/${String(pid)}/environ`, 'utf8');
    const token =
      environment
        .split('\0')
        .find(each => each.startsWith('FY_SESSION_TOKEN='))
        ?.slice(17) ?? '';
    expect(token.length).toBeGreaterThan(10);
    const flow = await ok('POST', '/v1/logins/sign-in', { loginId: LOGIN });
    const one = `/v1/logins/sign-in/${flow.flowId as string}`;
    const asFerret = async (method: string, route: string, body?: unknown): Promise<number> =>
      (
        await fetch(`${daemon.url}${route}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            'x-fy-request-id': crypto.randomUUID(),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
      ).status;
    // The credential is a real one: the same ferret may read the list of logins.
    expect(await asFerret('GET', '/v1/logins')).toBe(200);
    expect([
      await asFerret('POST', '/v1/logins/sign-in', { loginId: LOGIN }),
      await asFerret('GET', one),
      await asFerret('POST', one, { code: CODE }),
      await asFerret('DELETE', one),
      await asFerret('POST', '/v1/secrets', { name: 'MADE_UP_KEY', value: 'made-up-not-real' }),
    ]).toEqual([403, 403, 403, 403, 403]);
    await ok('DELETE', one);
    expect((await login())?.status.word).toBe('needs_sign_in');
  });

  it('does not go on by itself after the sign-in, and the code is found nowhere on the machine', async () => {
    await signIn(CODE);
    await until('the login works', async () => (await login())?.ended === undefined, 10_000);
    await Bun.sleep(5_000);
    expect(await told(MESSAGE)).toBe(0);
    expect([(await ferret(running)).state, (await ferret(died)).state]).toEqual(['idle', 'stopped']);
    const [code, state] = CODE.split('#') as [string, string];
    const found: string[] = [];
    for await (const [file, bytes] of files()) if (bytes.includes(code) || bytes.includes(state)) found.push(file);
    expect(found).toEqual([]);
    expect(daemon.logs()).not.toContain(code);
  });

  it('goes on with one press: a running one is told once, a stopped one is started once and told once', async () => {
    const [pid] = await tools(running);
    await press(running, 'message');
    await until('the running one was told', async () => (await told(MESSAGE)) === 1);
    expect(await tools(running)).toEqual([pid as number]);

    await press(died, 'resume');
    await until('the stopped one was told', async () => (await told(MESSAGE)) >= 2);
    await until('it is ready again', async () => (await ferret(died)).state === 'idle');
    await Bun.sleep(3_000);
    expect(await told(MESSAGE)).toBe(2);
    expect(await tools(died)).toHaveLength(1);
  });

  it('restarts without ever leaving two tools: the old one is gone, one new one runs, and it is told once', async () => {
    const [old] = await tools(running);
    await press(running, 'restart');
    await until('it was told after the restart', async () => (await told(MESSAGE)) >= 3);
    await until('it is ready again', async () => (await ferret(running)).state === 'idle');
    await Bun.sleep(3_000);
    const now = await tools(running);
    expect(now).toHaveLength(1);
    expect(now).not.toEqual([old as number]);
    expect(alive(old as number)).toBe(false);
    expect(await told(MESSAGE)).toBe(3);
  });
});

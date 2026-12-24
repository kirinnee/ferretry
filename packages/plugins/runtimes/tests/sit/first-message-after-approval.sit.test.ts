import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A ferret started in a repository whose harness files run commands is REFUSED until a person approves them. After the approval it
 * starts, and its first message must reach the model ONCE (a REAL `fyd` on an empty `FY_HOME` and the repository's fake `claude`,
 * whose transcript is the model's own log of what it was typed). A second start of the same ferret does not type it again.
 * Made-up repository, made-up task; ports the system picks only; loopback only.
 */
const TASK = 'Say hello from hookrepo';
let daemon: FreshDaemon;
let ferretId = '';

async function apply(change: unknown): Promise<void> {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', { change });
  expect(staged.status, `${staged.text}\n${daemon.logs().slice(-3000)}`).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
}

/** What the fake model was typed that points at the first task: the user lines of every transcript it wrote. */
async function firstTaskLines(): Promise<number> {
  let found = 0;
  for await (const file of new Bun.Glob('**/*.jsonl').scan({ cwd: daemon.root, absolute: true })) {
    if (!file.includes(`${path.sep}projects${path.sep}`)) continue;
    for (const line of (await readFile(file, 'utf8')).split('\n')) {
      if (line.includes('"role":"user"') && line.includes('turn-001.md')) found += 1;
    }
  }
  return found;
}

async function waitFor<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean, ms = 90_000): Promise<T> {
  const until = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < until) {
    await Bun.sleep(400);
    value = await read();
  }
  expect(done(value), `${what}: ${JSON.stringify(value)}\n${daemon.logs().slice(-3000)}`).toBe(true);
  return value;
}

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  const until = Date.now() + 30_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
      item.path.startsWith('limits'),
    );
    for (const item of held)
      expect((await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag })).status).toBe(200);
    if (held.length > 0 || Date.now() > until) break;
    await Bun.sleep(300);
  }
  await apply({ kind: 'setup.import', include: ['claude-code'] });
  // The made-up repository: one command hook, which the harness would run, so the files need an approval.
  await mkdir(path.join(daemon.project, '.claude'), { recursive: true });
  await writeFile(
    path.join(daemon.project, '.claude/settings.json'),
    JSON.stringify({
      hooks: {
        SessionStart: [
          { hooks: [{ type: 'command', command: `echo started >> ${path.join(daemon.root, 'hook-count.txt')}` }] },
        ],
      },
    }),
  );
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a start refused for the repository’s files gets its first message once after the approval (SIT)', () => {
  it('is refused: nothing is typed, the ferret is stopped, and the task is only written down', async () => {
    const started = await daemon.call('POST', '/v1/ferrets', {
      folder: daemon.project,
      harness: 'claude-code',
      mode: 'interactive',
      prompt: TASK,
    });
    expect(started.status, started.text).not.toBe(201);
    const listed = await daemon.call('GET', '/v1/ferrets');
    const all = (Array.isArray(listed.json) ? listed.json : (listed.json?.ferrets ?? [])) as { id: string }[];
    expect(all, listed.text).toHaveLength(1);
    ferretId = all[0]?.id ?? '';
    const ferret = await daemon.call('GET', `/v1/ferrets/${ferretId}`);
    expect([ferret.json.state, ferret.json.cause?.kind], daemon.logs().slice(-2000)).toEqual([
      'stopped',
      'start_failed',
    ]);
    expect(await firstTaskLines()).toBe(0);
  });

  it('is approved on its page: it starts, and the model is typed the first task exactly once', async () => {
    const read = await daemon.call('GET', `/v1/ferrets/${ferretId}/mcp/repo-files`);
    expect(read.status, read.text).toBe(200);
    const approved = await daemon.call('POST', `/v1/ferrets/${ferretId}/mcp/repo-files/approve`, {
      digest: read.json.digest,
    });
    expect([approved.status, approved.json?.resumed], approved.text).toEqual([200, 1]);

    await waitFor('the model is typed the first task', firstTaskLines, count => count >= 1);
    // Nothing more arrives: the count stays one while the harness settles.
    await Bun.sleep(6_000);
    expect(await firstTaskLines()).toBe(1);
  });

  it('a stop and a second start (Resume) does not type the first task again', async () => {
    const stopped = await daemon.call('POST', `/v1/ferrets/${ferretId}/stop?how=now`, {});
    expect(stopped.status, stopped.text).toBe(200);
    await waitFor(
      'the ferret is stopped',
      async () => (await daemon.call('GET', `/v1/ferrets/${ferretId}`)).json.state as string,
      state => state === 'stopped',
    );
    const resumed = await daemon.call('POST', `/v1/ferrets/${ferretId}/resume`, {});
    expect(resumed.status, resumed.text).toBe(200);
    await waitFor(
      'the ferret is up again',
      async () => (await daemon.call('GET', `/v1/ferrets/${ferretId}`)).json.state as string,
      state => state === 'idle' || state === 'working',
    );
    await Bun.sleep(6_000);
    expect(await firstTaskLines()).toBe(1);
  });
});

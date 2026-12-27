import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildFleetManifest } from '../../daemon/lib/manifest.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';

// Production fyd, synthetic executables only. No model, network, real home or real tmux server is used.
const ROOT = join(import.meta.dir, '../../../../..');
const STAMP = '2026-11-13T00:00:00.000Z';
let root: string;
let home: string;
let url: string;
let admin: string;
let child: ReturnType<typeof Bun.spawn> | undefined;
let logs = '';

async function put(path: string, text: string, mode = 0o600) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, text, { mode });
}

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${admin}`,
      'x-ferretry-client': 'cli',
      'x-fy-request-id': crypto.randomUUID(),
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, text: await response.text() };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-mode-admission-'));
  home = join(root, 'fy-home');
  await put(join(home, 'home.json'), JSON.stringify({ format: 1, createdBy: 'mode-test', createdAt: STAMP }));
  await put(join(home, 'config/limits.yaml'), 'enabled: false\n');
  await put(join(home, 'config/plugins.yaml'), 'plugins:\n  git-accounts: off\n  pulls: off\n  shells: off\n');
  await put(join(home, 'config/runtimes.yaml'), 'defaultRuntime: play\nautoResume: false\n');
  await put(join(home, 'config/harness-claude-code.yaml'), 'permissionMode: auto\nchannels: false\n');
  await put(join(home, 'config/logins/test.yaml'), 'harness: claude-code\nstore: environment\nenv: {}\n');
  await put(join(home, 'config/logins/codex-test.yaml'), 'harness: codex\nstore: environment\nenv: {}\n');
  await put(join(home, 'config/profiles/plain.yaml'), 'contents: []\n');
  await put(join(home, 'config/runtimes/play.yaml'), 'login: test\nprofile: plain\n');
  // A configured Codex runtime need not have legacy wrapper publication rows.
  await put(join(home, 'config/runtimes/code.yaml'), 'login: codex-test\nprofile: plain\n');
  await put(join(home, 'state/ferrets/tokens.json'), JSON.stringify({ format: 1, tokens: [] }));
  await put(
    join(home, 'fleet/ids.json'),
    JSON.stringify({
      version: 1,
      runtimes: { play: { id: '00000000-0000-4000-8000-000000000001', formerNames: ['work'] } },
    }),
  );
  const id = '00000000-0000-4000-8000-000000000001';
  const wrapper = join(root, 'bin/play');
  await put(
    join(home, 'fleet/manifest.json'),
    JSON.stringify(
      buildFleetManifest({
        generatedAt: STAMP,
        accounts: [
          {
            id,
            kind: 'claude',
            mode: 'auto',
            wrapper,
            home: join(home, 'fleet/homes', id),
            displayName: 'Synthetic Claude',
            defaultModel: 'synthetic',
            models: [{ id: 'synthetic', displayName: 'Synthetic', available: true }],
            available: true,
            unavailableReason: null,
          },
        ],
        runtimes: [
          {
            id,
            name: 'play',
            harness: 'claude',
            credential: 'test',
            profile: 'plain',
            wrapper,
            models: [{ id: 'synthetic', displayName: 'Synthetic', available: true }],
            defaultModel: 'synthetic',
          },
        ],
      }),
    ),
  );
  await mkdir(join(root, 'user-home'), { recursive: true });
  for (const [id, state] of [
    ['auto-running', 'starting'],
    ['auto-stopped', 'stopped'],
  ]) {
    await put(
      join(home, `state/ferrets/${id}/ferret.json`),
      JSON.stringify({
        format: 1,
        id,
        name: id,
        role: 'lead',
        mode: 'auto',
        harness: 'claude-code',
        runner: 'tmux',
        runtime: 'work',
        login: 'test',
        folder: root,
        state,
        birth: 'person',
        createdAt: STAMP,
        stateAt: STAMP,
        harnessConversation: '00000000-0000-4000-8000-000000000002',
      }),
    );
  }
  await put(join(root, 'bin/codex'), '#!/bin/sh\necho "codex-cli 0.1.0"\n', 0o700);
  await put(
    join(root, 'bin/claude'),
    `#!/bin/sh
case "$1" in
  --version) echo '2.1.0 (Claude Code)';;
  --help) echo '  --permission-mode <mode> (choices: "default", "acceptEdits", "bypassPermissions")';;
  *) exit 90;;
esac
`,
    0o700,
  );
  // This executable never starts a server or a process. It keeps every script it is handed: a ferret's `new-session` in there proves admission reached the runner.
  await put(
    join(root, 'bin/tmux'),
    `#!/bin/sh
case " $* " in
  *' -V '*) echo 'tmux 3.6a';;
  *' has-session '*) exit 1;;
  *' start-server '*) printf 'on\\nDISPLAY\\n';;
  *' source-file '*) cat >> '${root}/launches'; echo '%1|';;
  *' display-message '*) echo '3.6a';;
esac
`,
    0o700,
  );
  // Port 0: the system picks a free port, which is released at once for the daemon to bind.
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port;
  await probe.stop(true);
  url = `http://127.0.0.1:${port}`;
  const launch = testDaemon(join(ROOT, 'packages/core/kernel/host/fyd.ts'));
  child = Bun.spawn([...launch.cmd], {
    cwd: ROOT,
    env: {
      // A short PATH: a test daemon refuses a launch whose PATH it cannot search to the end, and the kernel searches 256 folders at most. The dev shell,
      // the pinned Chrome and the Nix folders the daemon adds are more, so nothing would start here for a reason that is not the row's.
      PATH: `${root}/bin:${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: join(root, 'user-home'),
      FY_HOME: home,
      FY_PORT: String(port),
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      FYD_BACKGROUND_DELAY_SECONDS: '0',
      LANG: 'C.UTF-8',
      ...launch.env,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) logs += new TextDecoder().decode(chunk);
  };
  void pump(child.stdout as ReadableStream<Uint8Array>);
  void pump(child.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (!/\bfyd \S+ ready \(/u.test(logs) && Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`fyd exited: ${logs.slice(-3000)}`);
    await Bun.sleep(100);
  }
  if (!/\bfyd \S+ ready \(/u.test(logs)) throw new Error(`fyd not ready: ${logs.slice(-3000)}`);
  admin = (await readFile(join(home, 'state/gate/admin-token'), 'utf8')).trim();
  // A profile or a runtime found on the disk waits for the owner: these are the owner's own.
  const asOwner = { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' };
  const status = (await (await fetch(`${url}/v1/config/status`, { headers: asOwner })).json()) as {
    pending: { path: string; etag: string }[];
  };
  for (const { path: file, etag } of status.pending) {
    const answer = await fetch(`${url}/v1/config/confirm`, {
      method: 'POST',
      headers: asOwner,
      body: JSON.stringify({ path: file, etag }),
    });
    if (!answer.ok) throw new Error(`confirming ${file} answered ${String(answer.status)}`);
  }
}, 100_000);

afterAll(async () => {
  if (child !== undefined) {
    child.kill('SIGTERM');
    await Promise.race([child.exited, Bun.sleep(5000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
  }
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

/** The `new-session` lines kept so far (the daemon hands tmux other scripts too, at its boot for one: those are no launch). */
const newSessions = async (): Promise<readonly string[]> => {
  const file = Bun.file(join(root, 'launches'));
  return (await file.exists()) ? (await file.text()).split('\n').filter(line => line.includes('new-session')) : [];
};

/** Waits until THIS ferret was launched. When it never is, the failure says what the daemon knows: the ferret's record and its log lines. */
const expectLaunched = async (answer: { readonly text: string }): Promise<void> => {
  const { id } = JSON.parse(answer.text) as { id: string };
  const launched = async () => (await newSessions()).some(line => line.includes(id));
  const until = Date.now() + 10_000;
  while (!(await launched()) && Date.now() < until) await Bun.sleep(30);
  if (await launched()) return;
  const record = await call('GET', `/v1/ferrets/${id}`);
  const log = await readFile(join(home, 'logs/fyd.log'), 'utf8').catch(() => logs);
  const said = log.split('\n').filter(line => line.includes(id) || line.includes('test mode refused'));
  throw new Error(`${id} was never launched.\n${record.text}\n${said.slice(-20).join('\n')}`);
};

const start = (runtime: string, mode: 'auto' | 'interactive') =>
  call('POST', '/v1/ferrets', {
    folder: root,
    runtime,
    mode,
    detach: true,
    ...(mode === 'auto' ? { prompt: 'synthetic admission test' } : {}),
  });

test('MUST 1: installed Claude without Auto admits normal launches and refuses auto through fyd', async () => {
  const normal = await start('play', 'interactive');
  expect(normal.status, `${normal.text}\n${logs}`).toBe(201);
  await expectLaunched(normal);
  const launches = await newSessions();
  const auto = await start('play', 'auto');
  expect(auto.status, auto.text).toBe(409);
  expect(auto.text).toContain('does not accept Auto mode');
  expect(await newSessions()).toEqual(launches);
});

test('MUST 2: former names retain published auto refusals on start', async () => {
  const path = join(home, 'fleet/manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  for (const account of manifest.accounts) account.autoRefusal = 'synthetic wrapper refuses Auto';
  await writeFile(path, JSON.stringify(manifest));
  const auto = await start('work', 'auto');
  expect(auto.status, auto.text).toBe(409);
  expect(auto.text).toContain('synthetic wrapper refuses Auto');
});

test('MUST 2: former names retain published auto refusals on restart', async () => {
  const restart = await call('POST', '/v1/restarts', { scope: 'ids', ids: ['auto-running'], when: 'now' });
  expect(restart.status, restart.text).toBe(200);
  expect(JSON.parse(restart.text)).toMatchObject({
    restarted: [],
    queued: [{ id: 'auto-running', reason: 'blocked' }],
  });
});

test('MUST 2: former names retain published auto refusals on resume', async () => {
  const resume = await call('POST', '/v1/ferrets/auto-stopped/resume', {});
  expect(resume.status, resume.text).toBe(409);
  expect(resume.text).toContain('synthetic wrapper refuses Auto');
});

test('R1: Codex without publication rows admits interactive and auto through fyd', async () => {
  const manifest = JSON.parse(await readFile(join(home, 'fleet/manifest.json'), 'utf8'));
  expect(manifest.accounts.every((account: { kind: string }) => account.kind !== 'codex')).toBe(true);
  expect(manifest.runtimes.every((runtime: { name: string }) => runtime.name !== 'code')).toBe(true);
  for (const mode of ['interactive', 'auto'] as const) {
    const started = await start('code', mode);
    expect(started.status, started.text).toBe(201);
    await expectLaunched(started);
  }
});

test('MUST 2: failed published-facts reads refuse auto before launch admission', async () => {
  const path = join(home, 'fleet/manifest.json');
  await rm(path);
  await mkdir(path);
  const auto = await start('play', 'auto');
  expect(auto.status, auto.text).toBe(409);
  expect(auto.text).toContain('auto launch could not be checked');
});

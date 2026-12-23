/**
 * A REAL `fyd` on a brand-new machine: an EMPTY `FY_HOME`, every plugin at its default, a synthetic `HOME`, loopback only, and a
 * port from the test range 7480-7499. Nothing of the person's is read: the stand-in `claude` is the repository's own fake
 * harness (`packages/plugins/logins/tests/support/fake-claude-tui.sh`), and the only sign-in is a synthetic one this file writes.
 *
 * It exists so that a first run is proven the way a person meets it: nothing seeded, nothing switched on by hand. A test built
 * on a seeded home (config files, a fixture plugin set) passed through the sweep S-1 fault, which only a bare home shows.
 */
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startOnFreePort } from '../../../../core/kernel/testing/free-port.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const FAKE_CLAUDE = path.join(ROOT, 'packages/plugins/logins/tests/support/fake-claude-tui.sh');
/** Loaded before `fyd`: even a mistakenly enabled hosted relay cannot dial outside this machine. */
const LOOPBACK_ONLY = path.join(ROOT, 'packages/plugins/relocate/tests/support/loopback-only.ts');

const FIRST_TEST_PORT = 7480;
const TEST_PORTS = 20;

/**
 * A free port of the range reserved for test daemons, found by walking it from a RANDOM start.
 *
 * It is only a guess about the next bind: the port is released here and the daemon binds it seconds later, so another test
 * process on the same machine (another lane, another train) can take it in between. `startFreshDaemon` therefore repeats the
 * start on a fresh pick when the daemon dies on a taken port. The random start is what keeps two such processes from walking the
 * same ports in the same order: a lowest-first walk sent every clash to the same few ports (7481, 7483).
 */
async function claimPort(): Promise<number> {
  const start = Math.floor(Math.random() * TEST_PORTS);
  for (let step = 0; step < TEST_PORTS; step++) {
    const candidate = FIRST_TEST_PORT + ((start + step) % TEST_PORTS);
    try {
      const probe = Bun.serve({ hostname: '127.0.0.1', port: candidate, fetch: () => new Response('') });
      await probe.stop(true);
      return candidate;
    } catch {
      /* another test owns this port */
    }
  }
  throw new Error('no test port in 7480-7499 is available');
}

export interface FreshDaemon {
  readonly root: string;
  readonly home: string;
  readonly userHome: string;
  readonly url: string;
  /** A folder with one commit: somewhere a ferret may be started. */
  readonly project: string;
  /** What the daemon has printed so far. */
  readonly logs: () => string;
  /** Asks as the owner at this machine (its loopback admin token). */
  readonly call: (
    method: string,
    route: string,
    body?: unknown,
  ) => Promise<{ status: number; text: string; json: any }>;
  readonly stop: () => Promise<void>;
}

export interface FreshDaemonOptions {
  /** Write the one synthetic Claude sign-in the host's own `~/.claude` would hold. */
  readonly signedInToClaude?: boolean;
  /** No Claude Code on the machine at all (no `claude` on PATH, none named to the daemon): a machine whose only AI tool is the built-in agent. */
  readonly withoutClaude?: boolean;
  /**
   * The daemon runs from an installed layout: its executable is named `fyd` and the `fy` client (this script's text) sits BESIDE it, the one
   * place the daemon trusts a client from (`bindProgram`). The built-in agent is launched through that client (`fy acp`).
   */
  readonly clientBesideDaemon?: string;
  /** Where a port comes from; a test swaps it to hand out a port that is taken, to prove the start is repeated on a fresh one. */
  readonly pick?: () => Promise<number> | number;
}

async function run(program: string, args: readonly string[], cwd: string): Promise<void> {
  const child = Bun.spawn([program, ...args], { cwd, stdout: 'ignore', stderr: 'pipe' });
  if ((await child.exited) !== 0) throw new Error(`${program} ${args.join(' ')} failed`);
}

/**
 * Starts the daemon on a port of the test range. A start whose daemon dies on a taken port ("Is port N in use?") leaves
 * nothing behind (no home, no child) and is repeated on a fresh port, at most five tries in all.
 */
export async function startFreshDaemon(options: FreshDaemonOptions = {}): Promise<FreshDaemon> {
  return await startOnFreePort(port => startOnPort(options, port), { pick: options.pick ?? claimPort });
}

async function startOnPort(options: FreshDaemonOptions, port: number): Promise<FreshDaemon> {
  const root = await mkdtemp(path.join(tmpdir(), 'fy-fresh-'));
  const home = path.join(root, 'fy-home');
  const userHome = path.join(root, 'user-home');
  const bin = path.join(root, 'bin');
  const project = path.join(root, 'project');
  // The home is the one thing a fresh machine has none of; the folder holds its mode, as the daemon asks of a home.
  await mkdir(home, { mode: 0o700 });
  await mkdir(userHome, { recursive: true });
  await mkdir(bin, { recursive: true });
  await mkdir(project, { recursive: true });
  // A TEST-ONLY harness CLI named `claude`, first on PATH: the daemon's test-mode guard refuses any other.
  if (options.withoutClaude !== true) {
    await copyFile(FAKE_CLAUDE, path.join(bin, 'claude'));
    await chmod(path.join(bin, 'claude'), 0o755);
  }
  for (const tool of ['git', 'tmux']) {
    const found = Bun.which(tool);
    if (found === null) throw new Error(`${tool} is needed for a fresh-machine run`);
    await symlink(found, path.join(bin, tool));
  }
  // The daemon's own executable: bun itself, unless a client must sit beside it (then a copy named `fyd`, as an install lays it out).
  let daemonExecutable = process.execPath;
  if (options.clientBesideDaemon !== undefined) {
    daemonExecutable = path.join(bin, 'fyd');
    await copyFile(process.execPath, daemonExecutable);
    await chmod(daemonExecutable, 0o755);
    await writeFile(path.join(bin, 'fy'), options.clientBesideDaemon, { mode: 0o755 });
  }
  await run('git', ['init', '-q', '.'], project);
  await run(
    'git',
    ['-c', 'user.email=fresh@example.test', '-c', 'user.name=fresh', 'commit', '-q', '--allow-empty', '-m', 'init'],
    project,
  );
  if (options.signedInToClaude === true) {
    await mkdir(path.join(userHome, '.claude'), { recursive: true });
    await writeFile(
      path.join(userHome, '.claude', '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'fake-e2e-access',
          refreshToken: 'fake-e2e-refresh',
          expiresAt: Date.now() + 3_600_000,
          scopes: ['user:inference'],
        },
      }),
      { mode: 0o600 },
    );
  }

  const url = `http://127.0.0.1:${port}`;
  let logs = '';
  // Offline, and gone when this test process is, even if it is killed before its teardown.
  const launch = testDaemon(path.join(ROOT, 'packages/core/kernel/host/fyd.ts'), [LOOPBACK_ONLY]);
  const child = Bun.spawn([daemonExecutable, ...launch.cmd.slice(1)], {
    cwd: ROOT,
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: userHome,
      FERRETRY_TEST: process.env.FERRETRY_TEST ?? '1',
      FY_HOME: home,
      FY_PORT: String(port),
      FY_URL: url,
      LANG: 'C.UTF-8',
      ...(options.withoutClaude === true ? {} : { FY_CLAUDE_BIN: path.join(bin, 'claude') }),
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      FYD_BACKGROUND_DELAY_SECONDS: '3600',
      ...launch.env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    for await (const chunk of stream) {
      logs += new TextDecoder().decode(chunk);
      if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
    }
  };
  void pump(child.stdout as ReadableStream<Uint8Array>);
  void pump(child.stderr as ReadableStream<Uint8Array>);

  const stop = async (): Promise<void> => {
    child.kill('SIGTERM');
    await Promise.race([child.exited, Bun.sleep(10_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
    // The daemon's own private tmux server (its socket is inside this sandbox's FY_HOME), asked to stop by that socket.
    const socket = path.join(home, 'state/terminals/tmux.sock');
    if (
      await stat(socket).then(
        () => true,
        () => false,
      )
    )
      await Bun.spawn(['tmux', '-S', socket, 'kill-server'], { stdout: 'ignore', stderr: 'ignore' }).exited;
    await rm(root, { recursive: true, force: true });
  };

  const until = Date.now() + 120_000;
  while (!ready && Date.now() < until) {
    if (child.exitCode !== null) {
      await rm(root, { recursive: true, force: true });
      throw new Error(`the fresh daemon exited: ${logs.slice(-3000)}`);
    }
    await Bun.sleep(200);
  }
  if (!ready) {
    await stop();
    throw new Error(`the fresh daemon did not become ready: ${logs.slice(-3000)}`);
  }
  const admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();

  return {
    root,
    home,
    userHome,
    url,
    project,
    logs: () => logs,
    stop,
    call: async (method, route, body) => {
      const response = await fetch(`${url}${route}`, {
        method,
        headers: {
          authorization: `Bearer ${admin}`,
          'content-type': 'application/json',
          'x-fy-request-id': crypto.randomUUID(),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { status: response.status, text, json };
    },
  };
}

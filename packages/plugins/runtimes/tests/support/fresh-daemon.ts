/**
 * A REAL `fyd` on a brand-new machine: an EMPTY `FY_HOME`, every plugin at its default, a synthetic `HOME`, loopback only, and a
 * free port the system picks. Nothing of the person's is read: the stand-in `claude` is the repository's own fake
 * harness (`packages/plugins/logins/tests/support/fake-claude-tui.sh`), and the only sign-in is a synthetic one this file writes.
 *
 * It exists so that a first run is proven the way a person meets it: nothing seeded, nothing switched on by hand. A test built
 * on a seeded home (config files, a fixture plugin set) passed through the sweep S-1 fault, which only a bare home shows.
 */
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOnFreePort } from '../../../../core/kernel/testing/free-port.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const FAKE_CLAUDE = path.join(ROOT, 'packages/plugins/logins/tests/support/fake-claude-tui.sh');
/** Loaded before `fyd`: even a mistakenly enabled hosted relay cannot dial outside this machine. */
const LOOPBACK_ONLY = path.join(ROOT, 'packages/plugins/relocate/tests/support/loopback-only.ts');

/** Loaded after it: the makers' API is a server of the test. */
const MAKER_STAND_IN = fileURLToPath(import.meta.resolve('./maker-stand-in.ts'));

export interface FreshDaemon {
  readonly root: string;
  readonly home: string;
  readonly userHome: string;
  readonly url: string;
  /** A folder with one commit: somewhere a ferret may be started. */
  readonly project: string;
  /** The first folder of the daemon's own PATH: the `claude`, `git` and `tmux` it finds. */
  readonly bin: string;
  /** What the daemon has printed so far. */
  readonly logs: () => string;
  /** Asks as the owner at this machine (its loopback admin token). */
  readonly call: (
    method: string,
    route: string,
    body?: unknown,
    /** The request's own id, where a route ties it to one in the body (a message's `sendId`). */
    requestId?: string,
    /** The program that calls, by its own word: the owner's `fy` says `cli`. A call that says nothing passes for a page of a browser. */
    client?: string,
  ) => Promise<{ status: number; text: string; json: any }>;
  readonly stop: () => Promise<void>;
  /**
   * Stops the daemon (SIGTERM) and starts it again on the SAME home and port, answering as soon as the new one accepts requests
   * (not when it has finished starting what it owes): the moment a person's first press after a restart lands in.
   * `whileDown` runs with no daemon (a file the next boot will find changed). Answers how long the stop took.
   */
  readonly restart: (whileDown?: () => Promise<void>, how?: RestartOptions) => Promise<{ readonly stopMs: number }>;
}

/** How a daemon is taken down and what comes up in its place. */
interface RestartOptions {
  /** `SIGKILL` gives the daemon no time to let go of anything (default `SIGTERM`, the polite stop). */
  readonly signal?: 'SIGTERM' | 'SIGKILL';
  /** The executable of a SECOND BUILD that starts in its place on the same home (a copy named `fyd` with its `fy` beside it); the folder's old build stays on PATH. */
  readonly executable?: string;
}

export interface FreshDaemonOptions {
  /** Write the one synthetic Claude sign-in the host's own `~/.claude` would hold. */
  readonly signedInToClaude?: boolean;
  /** Modules the daemon's process loads first (`bun --preload`): a test's seam at the process boundary. */
  readonly preloads?: readonly string[];
  /** No Claude Code on the machine at all (no `claude` on PATH, none named to the daemon): a machine whose only AI tool is the built-in agent. */
  readonly withoutClaude?: boolean;
  /**
   * Codex is on the machine: a stand-in `codex` that prints the home it was given and that home's sign-in, and signs in when asked to
   * `made-up-sign-in`. `signed-in` has a synthetic `~/.codex/auth.json`; `never-started` has no `~/.codex` at all.
   */
  readonly codex?: 'signed-in' | 'never-started';
  /**
   * The daemon runs from an installed layout: its executable is named `fyd` and the `fy` client (this script's text) sits BESIDE it, the one
   * place the daemon trusts a client from (`bindProgram`). The built-in agent is launched through that client (`fy acp`).
   */
  readonly clientBesideDaemon?: string;
  /**
   * The name of that executable (default `fyd`). Named `bun`, the daemon knows itself for a source checkout, and so knows a client run
   * from it by the same file: what `fy job run` must prove before the daemon takes its word that a job is kept.
   */
  readonly daemonNamed?: 'bun';
  /** When the housekeeping jobs may begin, in seconds after the start (default: an hour, so never within a test). */
  readonly backgroundDelaySeconds?: number;
  /** Hosts outside this machine the daemon may reach, for a realworld test of exactly them (default: none). */
  readonly mayReach?: readonly string[];
  /** A server of the test that stands in for the makers' own API (what is left on a login): the daemon's requests to it go there. */
  readonly makerAt?: string;
  /** Where a port comes from; a test swaps it to hand out a port that is taken, to prove the start is repeated on a fresh one. */
  readonly pick?: () => Promise<number> | number;
  /** Runs once the folders exist and BEFORE the daemon starts: files a machine already had (a built shell, say). */
  readonly seed?: (where: {
    readonly root: string;
    readonly home: string;
    readonly userHome: string;
    readonly bin: string;
    readonly project: string;
  }) => Promise<void>;
}

async function run(program: string, args: readonly string[], cwd: string): Promise<void> {
  const child = Bun.spawn([program, ...args], { cwd, stdout: 'ignore', stderr: 'pipe' });
  if ((await child.exited) !== 0) throw new Error(`${program} ${args.join(' ')} failed`);
}

/** A port taken between the pick and the daemon's bind (another test file runs beside this one) starts a wholly new machine on another port. */
export async function startFreshDaemon(options: FreshDaemonOptions = {}): Promise<FreshDaemon> {
  return await startOnFreePort(async port => await startOnPort(options, port), { pick: options.pick });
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
  if (options.codex !== undefined) {
    await writeFile(
      path.join(bin, 'codex'),
      [
        '#!/bin/sh',
        '[ "$1" = --version ] && { echo "codex-cli 0.170.0"; exit 0; }',
        'echo "home=$CODEX_HOME"',
        'for word in "$@"; do [ "$word" = made-up-sign-in ] && echo signed-in-through-the-link >"$CODEX_HOME/auth.json"; done',
        '[ ! -e "$CODEX_HOME/auth.json" ] || cat "$CODEX_HOME/auth.json"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
  }
  if (options.codex === 'signed-in') {
    await mkdir(path.join(userHome, '.codex'), { recursive: true });
    await writeFile(path.join(userHome, '.codex', 'auth.json'), '{"tokens":{"account_id":"made-up-account"}}\n', {
      mode: 0o600,
    });
  }
  for (const tool of ['git', 'tmux']) {
    const found = Bun.which(tool);
    if (found === null) throw new Error(`${tool} is needed for a fresh-machine run`);
    await symlink(found, path.join(bin, tool));
  }
  // The daemon's own executable: bun itself, unless a client must sit beside it (then a copy named `fyd`, as an install lays it out).
  let daemonExecutable = process.execPath;
  if (options.clientBesideDaemon !== undefined) {
    daemonExecutable = path.join(bin, options.daemonNamed ?? 'fyd');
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

  await options.seed?.({ root, home, userHome, bin, project });

  const url = `http://127.0.0.1:${port}`;
  let logs = '';
  // Offline, and gone when this test process is, even if it is killed before its teardown.
  const launch = testDaemon(path.join(ROOT, 'packages/core/kernel/host/fyd.ts'), [
    LOOPBACK_ONLY,
    ...(options.preloads ?? []),
    ...(options.makerAt === undefined ? [] : [MAKER_STAND_IN]),
  ]);
  const spawnDaemon = () =>
    Bun.spawn([daemonExecutable, ...launch.cmd.slice(1)], {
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
        FYD_BACKGROUND_DELAY_SECONDS: String(options.backgroundDelaySeconds ?? 3600),
        ...launch.env,
        ...(options.makerAt === undefined ? {} : { FY_TEST_MAKER_AT: options.makerAt }),
        ...(options.mayReach === undefined ? {} : { FY_TEST_MAY_REACH: options.mayReach.join(',') }),
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
  let child = spawnDaemon();
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    for await (const chunk of stream) {
      logs += new TextDecoder().decode(chunk);
      if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
    }
  };
  const attach = (): void => {
    void pump(child.stdout as ReadableStream<Uint8Array>);
    void pump(child.stderr as ReadableStream<Uint8Array>);
  };
  attach();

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

  const restart = async (
    whileDown?: () => Promise<void>,
    how: RestartOptions = {},
  ): Promise<{ readonly stopMs: number }> => {
    const stoppingAt = Date.now();
    child.kill(how.signal ?? 'SIGTERM');
    await Promise.race([child.exited, Bun.sleep(10_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
    const stopMs = Date.now() - stoppingAt;
    await whileDown?.();
    if (how.executable !== undefined) daemonExecutable = how.executable;
    logs += '\n--- restarted ---\n';
    ready = false;
    child = spawnDaemon();
    attach();
    // Accepting requests is enough: a person's first press after a restart comes before the daemon has finished starting.
    const answerBy = Date.now() + 120_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`the restarted daemon exited: ${logs.slice(-3000)}`);
      if (
        await fetch(url).then(
          () => true,
          () => false,
        )
      )
        return { stopMs };
      if (Date.now() > answerBy) throw new Error(`the restarted daemon did not answer: ${logs.slice(-3000)}`);
      await Bun.sleep(50);
    }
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
    bin,
    logs: () => logs,
    stop,
    restart,
    call: async (method, route, body, requestId = crypto.randomUUID(), client) => {
      const response = await fetch(`${url}${route}`, {
        method,
        headers: {
          authorization: `Bearer ${admin}`,
          'content-type': 'application/json',
          'x-fy-request-id': requestId,
          ...(client === undefined ? {} : { 'x-ferretry-client': client }),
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

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { FerretRecordSchema } from '../../../../core/ferrets/contract/ids.ts';
import { FerretTokensSchema } from '../../../../core/ferrets/contract/state.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';
import { DAEMON_RUNTIME_TUNING } from '../../../src/lib/daemon/runtime-tuning.ts';

/**
 * A REAL 5.0 daemon for a CLI test: the production `fyd` (every real plugin, the real route spine, grants and Asks engine)
 * on a temp FY_HOME with an OS-chosen loopback port, and the REAL `fy` run as a child process against it, as a ferret
 * (its own session id and bearer) or as the owner (no session). Nothing here is a fixture of the daemon's answers: a verb
 * that did nothing, wrote to the wrong item, or closed fewer than it said shows in the board the daemon serves afterwards.
 *
 * Ferrets are seeded as schema-validated records with a bearer each, so no harness, model or pane is ever launched.
 * Fake values only; loopback only; nothing reads a real home or credential. The test file calls `dispose()` from its own
 * `afterAll` (a hook cannot be registered from inside `beforeAll`), which stops the daemon and removes the home.
 */

const ROOT = join(import.meta.dir, '../../../../..');
const FYD = join(ROOT, 'packages/core/kernel/host/fyd.ts');
const FY = join(ROOT, 'packages/cli/bin/fy.ts');
/** The name a package gives its own program: the first key of its `bin`. */
const programOf = (folder: string): string =>
  Object.keys((JSON.parse(readFileSync(join(ROOT, folder, 'package.json'), 'utf8')) as { bin: object }).bin)[0] ?? '';
/**
 * `CLI_BIN` names a COMPILED CLI, as in the SIT tier: the same rows then run with that file and the daemon beside it, as they are shipped (the
 * macOS smoke does it on a real Mac). Unset: from the source. A compiled daemon does not end by itself when its test is cut off hard.
 */
const BUILT = (process.env.CLI_BIN ?? '') === '' ? undefined : resolve(process.env.CLI_BIN ?? '');
const BUILT_FYD =
  BUILT === undefined
    ? undefined
    : join(
        dirname(BUILT),
        `${programOf('packages/core/kernel')}${basename(BUILT).slice(programOf('packages/cli').length)}`,
      );
/** The real `fy`, as a command. */
export const FY_COMMAND: readonly string[] = BUILT === undefined ? [process.execPath, FY] : [BUILT];
const STAMP = '2026-11-13T00:00:00.000Z';
const READY_MS = 90_000;

export interface SeededFerret {
  readonly id: string;
  readonly mode: 'auto' | 'interactive';
  /** Who started it is not in its record, as in one from before that was kept. Absent: a person did. */
  readonly unknownBirth?: true;
  /** The project it was started in, as its record says (a project's uuid). Absent: none was written. */
  readonly project?: string;
  /** The Claude Code runtime it runs as (its file is in the seed). Absent: a Codex ferret with none. */
  readonly runtime?: string;
  /** The lead this ferret is a helper of. */
  readonly parent?: string;
  /** The folder it works in, below the one that holds the daemon's home and the person's (`user-home/…`). Absent: that one itself. */
  readonly folder?: string;
}

export interface RanFy {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  /** The stdout parsed as JSON when it is, else undefined. */
  readonly json: unknown;
}

export interface RealDaemon {
  readonly home: string;
  /** The last lines of the daemon's log that warn, for the message of a row that fails. */
  warnings(): Promise<string>;
  /** Stops the daemon and removes its home. */
  dispose(): Promise<void>;
  /** One owner request to the daemon's HTTP API (the admin bearer from the home's own token file), for what the CLI does not say. */
  call(
    method: string,
    path: string,
    body?: unknown,
    headers?: Readonly<Record<string, string>>,
  ): Promise<{ status: number; text: string }>;
  /** The bearer a seeded ferret presents, for a raw request the CLI would refuse before sending (a fake value, this home only). */
  tokenOf(ferret: string): string;
  /** Runs `fy <args>` as a ferret (`actor` is its id) or as the owner (`'owner'`). */
  fy(actor: string, args: readonly string[], folder?: string, stdin?: string): Promise<RanFy>;
  /** Runs any program as it runs in that ferret's terminal, with `env` beside what the ferret has. */
  run(
    actor: string,
    cmd: readonly string[],
    folder: string,
    env?: Readonly<Record<string, string>>,
    stdin?: string,
  ): Promise<RanFy>;
}

/**
 * @param seed files (path under FY_HOME → text) written before the first boot: the state a ferret with no live agent cannot
 *   be made to produce (a message the owner sent it, which a daemon without a pane refuses to take).
 * @param options.workOn start with Board and Agenda on (`config/plugins.yaml` `work: on`, which is off by default).
 * @param options.newHome leave the home folder MISSING, so the daemon makes it NEW (a first boot, which writes
 *   `config/plugins.yaml` with `work: on`); every other start here is a home that already exists. No ferrets, no seed.
 * @param options.restartable run the daemon as a detached process of its own (not a child of this test), the way a
 *   service manager runs it, and let `fy daemon restart` start it again from `FY_DAEMON_BIN`: what a verb that restarts
 *   the daemon needs. `fy` then finds the daemon by its run record, so a restart on another port is followed.
 * @param options.programs programs of a test's own (name → script), first on the `PATH` of the daemon and of every `fy`.
 * @param options.background the background jobs run from the start, not an hour later.
 * @param options.preload a module the daemon process loads first (`bun --preload`): a test's seam at the process boundary.
 */
export async function bootRealDaemon(
  ferrets: readonly SeededFerret[],
  seed: Readonly<Record<string, string>> = {},
  options: {
    readonly preload?: string;
    readonly workOn?: boolean | string;
    readonly restartable?: boolean;
    readonly programs?: Readonly<Record<string, string>>;
    readonly background?: boolean;
    readonly newHome?: boolean;
  } = {},
): Promise<RealDaemon> {
  // Short: a Unix socket of the daemon (a project key's agent) lies below it, and its path holds 100 bytes.
  const root = await mkdtemp(join(tmpdir(), 'fyr-'));
  const home = join(root, 'fy-home');
  const userHome = join(root, 'user-home');
  await mkdir(userHome, { recursive: true });
  if (options.newHome === true && (ferrets.length > 0 || Object.keys(seed).length > 0))
    throw new Error('a new home has no ferrets and no seed: they would be there before its first boot');
  if (options.newHome !== true) {
    for (const path of ['config', 'state/ferrets']) await mkdir(join(home, path), { recursive: true });
    // As the kernel makes it: a folder others can change holds nothing for a ferret, and a test's umask makes one.
    await chmod(join(home, 'state'), 0o700);
    await writeFile(
      join(home, 'home.json'),
      JSON.stringify({ format: 1, createdBy: 'cli-real-daemon', createdAt: STAMP }),
    );
  }
  for (const [path, text] of Object.entries(seed)) {
    await mkdir(join(home, path, '..'), { recursive: true });
    await writeFile(join(home, path), text);
  }

  const programs = Object.entries(options.programs ?? {});
  const bin = join(root, 'programs');
  if (programs.length > 0) await mkdir(bin);
  for (const [name, script] of programs) await writeFile(join(bin, name), script, { mode: 0o755 });

  const tokens: Record<string, string> = {};
  for (const ferret of ferrets) {
    await mkdir(join(home, 'state/ferrets', ferret.id), { recursive: true });
    const folder = join(root, ferret.folder ?? '');
    await mkdir(folder, { recursive: true });
    const record = FerretRecordSchema.parse({
      format: 1,
      id: ferret.id,
      name: ferret.id,
      role: ferret.parent === undefined ? 'lead' : 'helper',
      ...(ferret.parent === undefined ? {} : { parent: ferret.parent }),
      ...(ferret.project === undefined ? {} : { projectId: ferret.project }),
      mode: ferret.mode,
      harness: ferret.runtime === undefined ? 'codex' : 'claude-code',
      ...(ferret.runtime === undefined ? {} : { runtime: ferret.runtime }),
      runner: 'tmux',
      folder,
      // 'starting', never a live-looking 'working'/'idle': the boot pass and the 30 s sweep settle a live record whose
      // pane the runner proves gone as stopped (terminal_gone) and a stopped ferret's bearer authenticates nobody.
      state: 'starting',
      ...(ferret.unknownBirth === true ? {} : { birth: 'person' }),
      createdAt: STAMP,
      stateAt: STAMP,
    });
    await writeFile(join(home, 'state/ferrets', ferret.id, 'ferret.json'), JSON.stringify(record));
    tokens[ferret.id] = `fys_${randomBytes(32).toString('base64url')}`;
  }
  if (options.newHome !== true)
    await writeFile(
      join(home, 'state/ferrets/tokens.json'),
      JSON.stringify(
        FerretTokensSchema.parse({
          format: 1,
          tokens: Object.entries(tokens).map(([ferret, token]) => ({
            ferret,
            digest: createHash('sha256').update(token).digest('hex'),
            issuedAt: STAMP,
          })),
        }),
      ),
      { mode: 0o600 },
    );
  const base = {
    PATH: `${programs.length > 0 ? `${bin}:` : ''}${process.env.PATH ?? '/usr/bin:/bin'}`,
    HOME: userHome,
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    LANG: 'C.UTF-8',
    FY_HOME: home,
    // Offline, as scripts/ci/test.sh runs every tier.
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    FYD_BACKGROUND_DELAY_SECONDS: options.background === true ? '0' : '3600',
  };
  // A restart is the CLI's, so the daemon it starts is its own process: one `fyd` wrapper it can launch by path.
  const wrapper = join(root, 'fyd-wrapper.sh');
  // Offline, and gone when this test process is (even if it is killed before its teardown): one recipe for every spawner.
  const launch = testDaemon(FYD, options.preload === undefined ? [] : [options.preload]);
  if (BUILT_FYD !== undefined && options.preload !== undefined)
    throw new Error('a compiled fyd loads no module of a test: run this file without CLI_BIN');
  const fyd = BUILT_FYD === undefined ? [...launch.cmd] : [BUILT_FYD];
  if (options.restartable === true) {
    await writeFile(wrapper, `#!/bin/sh\nexec ${fyd.map(word => `'${word}'`).join(' ')} "$@"\n`, { mode: 0o755 });
  }
  /** Starts `fyd` on this home and waits until it is ready: its process, and where and as whom to reach it. */
  const start = async (): Promise<{ child: ReturnType<typeof Bun.spawn>; url: string; admin: string }> => {
    const child = Bun.spawn({
      // Restartable: a background job of a shell that exits, so the daemon is reparented and reaped by init, not by us.
      cmd: options.restartable === true ? ['sh', '-c', '"$0" &', wrapper] : fyd,
      cwd: ROOT,
      // The engine options `fy` starts every real daemon with, from their one place: memory, pauses and times measured here
      // are those of a real daemon. Only the daemon gets them, as in life: not `fy`, not what a ferret runs.
      env: { ...base, ...DAEMON_RUNTIME_TUNING, ...launch.env, FY_PORT: '0' },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const log: string[] = [];
    let ready = false;
    const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) {
        const text = decoder.decode(chunk, { stream: true });
        log.push(text);
        if (/\bfyd \S+ ready \(/u.test(text)) ready = true;
      }
    };
    void pump(child.stderr as ReadableStream<Uint8Array>);
    void pump(child.stdout as ReadableStream<Uint8Array>);
    const until = Date.now() + READY_MS;
    while (!ready && Date.now() < until) {
      if (child.exitCode !== null && (options.restartable !== true || child.exitCode !== 0))
        throw new Error(`fyd exited ${String(child.exitCode)}: ${log.join('').slice(-1500)}`);
      await Bun.sleep(50);
    }
    if (!ready) {
      await stop(child);
      throw new Error(`fyd was not ready in ${String(READY_MS)} ms: ${log.join('').slice(-1500)}`);
    }
    const { url } = await runRecord();
    const admin = (await readFile(join(home, 'state/gate/admin-token'), 'utf8')).trim();
    return { child, url, admin };
  };
  /** Where the daemon recorded it is serving now, and as which process: a restart moves both. */
  const runRecord = async (): Promise<{ url: string; pid: number }> => {
    const run = JSON.parse(await readFile(join(home, 'run/daemon.json'), 'utf8')) as { port: number; pid: number };
    return { url: `http://127.0.0.1:${String(run.port)}`, pid: run.pid };
  };
  const stop = async (child: ReturnType<typeof Bun.spawn>): Promise<void> => {
    if (options.restartable === true) {
      // The daemon now serving (maybe one `fy daemon restart` started) is whatever the run record names.
      const pid = await runRecord().then(
        record => record.pid,
        () => undefined,
      );
      if (pid === undefined) return;
      for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
        try {
          process.kill(pid, signal);
        } catch {
          return;
        }
        for (let waited = 0; waited < 10_000; waited += 200) {
          await Bun.sleep(200);
          try {
            process.kill(pid, 0);
          } catch {
            return;
          }
        }
      }
      return;
    }
    child.kill('SIGTERM');
    await Promise.race([child.exited, Bun.sleep(10_000)]);
    child.kill('SIGKILL');
  };
  let { child, url, admin } = await start();
  await confirmWrittenPrograms(url, admin, Object.keys(seed));
  const dispose = async (): Promise<void> => {
    await stop(child);
    await rm(root, { recursive: true, force: true });
  };
  if (options.restartable === true) {
    // Written through the config route, not onto the disk: the daemon then keeps its record of what it put into effect,
    // which is where `fy` finds the port to look at once the stopped daemon has taken its run record with it.
    const put = await fetch(`${url}/v1/config/file`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' },
      body: JSON.stringify({
        path: 'connections.yaml',
        text: `direct:\n  host: 127.0.0.1\n  port: 0\n`,
      }),
    });
    if (!put.ok) throw new Error(`naming the port failed (${String(put.status)}): ${await put.text()}`);
  }
  if (options.workOn !== undefined && options.workOn !== false) {
    // Turning `work` on is a loosening, held for a person; the host's admin token is that person at the machine, so it
    // applies at once, and the plugins it starts are chosen at boot, so the daemon restarts on it.
    const put = await fetch(`${url}/v1/config/file`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'plugins.yaml', text: options.workOn === true ? 'work: on\n' : options.workOn }),
    });
    if (!put.ok) throw new Error(`turning work on failed (${String(put.status)}): ${await put.text()}`);
    await stop(child);
    ({ child, url, admin } = await start());
  }
  const daemon: RealDaemon = {
    home,
    dispose,
    warnings: async () =>
      (await readFile(join(home, 'logs/fyd.log'), 'utf8').catch(() => ''))
        .split('\n')
        .filter(line => /"(?:warn|error)"/u.test(line))
        .slice(-20)
        .join('\n'),
    async call(method, path, body, headers = {}) {
      if (options.restartable === true) url = (await runRecord()).url;
      const response = await fetch(`${url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${admin}`,
          'x-ferretry-client': 'cli',
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, text: await response.text() };
    },
    tokenOf: ferret => tokens[ferret] ?? '',
    async fy(actor, args, folder = ROOT, stdin = undefined) {
      return await daemon.run(actor, [...FY_COMMAND, ...args], folder, {}, stdin);
    },
    async run(actor, cmd, folder, env = {}, stdin = undefined) {
      const proc = Bun.spawn({
        cmd: [...cmd],
        cwd: folder,
        env: {
          ...base,
          PWD: folder,
          // Restartable: no pinned address; `fy` follows the run record to wherever a restart put the daemon.
          ...(options.restartable === true ? { FY_DAEMON_BIN: wrapper, ...launch.env } : { FY_URL: url }),
          ...(actor === 'owner' ? {} : { FY_SESSION_ID: actor, FY_SESSION_TOKEN: tokens[actor] ?? '' }),
          ...env,
        },
        stdin: stdin === undefined ? 'ignore' : 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      if (stdin !== undefined && typeof proc.stdin === 'object') {
        proc.stdin.write(stdin);
        await proc.stdin.end();
      }
      const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      let json: unknown;
      try {
        json = JSON.parse(out);
      } catch {
        json = undefined;
      }
      return { code, out, err, json };
    },
  };
  return daemon;
}

/**
 * The owner at the machine confirms every configuration file a test wrote onto the disk by hand and that waits: such a file waits for
 * the owner at the next load (a hand edit of a program is held), and the owner's own `confirm` puts it into effect, as the
 * test means "the owner's own files". Named by path and the etag it reads, as the route wants.
 */
async function confirmWrittenPrograms(url: string, admin: string, paths: readonly string[]): Promise<void> {
  const headers = { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' };
  for (const path of paths) {
    const relative = path.replace(/^config\//u, '');
    if (relative === path) continue;
    const got = await fetch(`${url}/v1/config/file?path=${encodeURIComponent(relative)}`, { headers });
    if (!got.ok) continue;
    const { etag, state } = (await got.json()) as { etag: string; state: string };
    if (state !== 'pending') continue;
    const answer = await fetch(`${url}/v1/config/confirm`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ path: relative, etag }),
    });
    const said = (await answer.json().catch(() => ({}))) as { confirmed?: boolean };
    // A held file the owner could not confirm stops the test here, not at some later, opaque failure.
    if (!answer.ok || said.confirmed !== true)
      throw new Error(`confirming ${relative} for the owner failed (${String(answer.status)})`);
  }
}

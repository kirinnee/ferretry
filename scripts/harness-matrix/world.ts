/**
 * The throwaway world one matrix run lives in: a made-up user home, a Ferretry home, a project folder, a PATH of its own, and a
 * REAL compiled daemon (`fyd`) started from an install folder that an update can replace file by file, as the standalone updater does.
 *
 * Only processes this run started are ended, by their own handle, after their command line was checked. No relay is ever dialled
 * (`FY_RELAY_DIRECTORY_ORIGIN=off`), nothing here reads the real home, and every value is made up.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Json } from './model.ts';

/** A named fault of the TEST RIG itself (a missing site build, a program that is not the pinned version, a daemon that is not the build
 * it should be). It is the only thing the matrix reports as RIG; any other unexpected error is BROKEN, never hidden as RIG and never claimed as red. */
export class RigFault extends Error {}

export const sha256File = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

export const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
export const now = (): number => Date.now();

export interface Ran {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

export interface Api {
  readonly status: number;
  readonly text: string;
  readonly json: Json;
}

const PROGRAMS = ['fy', 'fyd', 'fyd-browser-worker', 'fyw'] as const;

const hostSuffix = (): string => {
  const arch = Bun.spawnSync(['uname', '-m']).stdout.toString().trim();
  return arch === 'aarch64' || arch === 'arm64' ? 'linux-arm64' : 'linux-x64-baseline';
};

/** The compiled files of one build, whatever way they are named (`fyd` or `fyd-linux-x64-baseline`). */
export const buildFiles = (buildDir: string): Record<string, string> => {
  const suffix = hostSuffix();
  const out: Record<string, string> = {};
  for (const name of PROGRAMS) {
    for (const candidate of [
      join(buildDir, name),
      join(buildDir, `${name}-${suffix}`),
      join(buildDir, 'raw', `${name}-${suffix}`),
    ]) {
      if (existsSync(candidate)) {
        out[name] = candidate;
        break;
      }
    }
  }
  if (out.fy === undefined || out.fyd === undefined) throw new Error(`no compiled fy and fyd in ${buildDir}`);
  return out;
};

export interface WorldOptions {
  readonly root: string;
  /** Folder of the compiled build the machine starts on. */
  readonly build: string;
  /** The real program (`claude` or `codex`): the file linked into the PATH. */
  readonly programBinary: string;
  readonly programName: 'claude' | 'codex';
  /** The server's own `sh` is dash; a bash `sh` hides faults the owner's computer does not have. Default keeps the server's own. */
  readonly bashSh?: boolean;
  readonly label?: string;
}

export interface World {
  readonly root: string;
  readonly userHome: string;
  readonly fyHome: string;
  readonly project: string;
  readonly bin: string;
  readonly install: string;
  readonly port: number;
  readonly url: string;
  readonly env: Record<string, string>;
  readonly logs: string;
  /** (Re)start the daemon from the install folder. Resolves when it says it is ready (or false after 180 s). `pid` and `exeSha256` are of the process that is really running. */
  startDaemon(tag: string): Promise<{ ready: boolean; ms: number; log: string; pid: number; exeSha256: string }>;
  /** sha256 of the programs now in the install folder, as they were copied from the build. */
  installedSha256(): Record<string, string>;
  /** SIGTERM to the daemon this world started, after checking it is a `fyd`; waits for it to end. */
  stopDaemon(signal?: 'SIGTERM' | 'SIGKILL'): Promise<boolean>;
  /** The update: replace the install folder's files with another build's, by rename, as the standalone updater does. */
  installBuild(buildDir: string): void;
  fy(
    args: readonly string[],
    options?: { readonly input?: string; readonly env?: Record<string, string>; readonly timeoutMs?: number },
  ): Ran;
  api(method: string, route: string, body?: unknown): Promise<Api>;
  /** Writes a config file through the daemon and confirms a hold the way the owner would. */
  writeConfig(file: string, body: string): Promise<void>;
  /** The daemon's own log text. */
  daemonLog(): string;
  pid(): number;
  /** `fyd` ready line of the daemon now running. */
  readonly log: (line: string) => void;
}

const freePort = (): number => {
  for (let i = 0; i < 50; i++) {
    const port = 20_000 + Math.floor(Math.random() * 30_000);
    try {
      const probe = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('') });
      void probe.stop(true);
      return port;
    } catch {
      /* taken: try another */
    }
  }
  throw new Error('no free port');
};

export const makeWorld = (options: WorldOptions): World => {
  const { root } = options;
  const userHome = join(root, 'user');
  // HM_NAMED_HOME=1: the daemon's state home is NAMED (FY_HOME, a folder that is not <HOME>/.ferretry), as a machine with a second daemon has it
  const named = process.env.HM_NAMED_HOME === '1';
  const fyHome = named ? join(root, 'named-home') : join(userHome, '.ferretry');
  const project = join(root, 'project');
  const bin = join(root, 'bin');
  const install = join(root, 'install');
  const logs = join(root, 'logs');
  for (const dir of [root, userHome, project, bin, install, logs]) mkdirSync(dir, { recursive: true });
  const port = freePort();
  const url = `http://127.0.0.1:${String(port)}`;
  const say = (line: string): void => {
    const stamp = new Date().toISOString().slice(11, 19);
    console.log(`[${stamp}] ${options.label === undefined ? '' : `${options.label} `}${line}`);
  };

  const installed: Record<string, string> = {};
  const installFrom = (buildDir: string): void => {
    const files = buildFiles(buildDir);
    for (const [name, from] of Object.entries(files)) {
      const target = join(install, name);
      const next = `${target}.new`;
      copyFileSync(from, next);
      chmodSync(next, 0o755);
      renameSync(next, target);
      // what was copied is what the build holds, byte for byte
      installed[name] = sha256File(target);
      if (installed[name] !== sha256File(from))
        throw new RigFault(`${name} copied from ${buildDir} differs from the build`);
    }
  };
  installFrom(options.build);

  for (const tool of ['git', 'tmux']) {
    const found = Bun.which(tool);
    if (found === null) throw new Error(`${tool} is needed`);
    symlinkSync(found, join(bin, tool));
  }
  symlinkSync(join(install, 'fy'), join(bin, 'fy'));
  symlinkSync(options.programBinary, join(bin, options.programName));
  if (options.bashSh === true) {
    const bash = Bun.which('bash');
    if (bash !== null) symlinkSync(bash, join(bin, 'sh'));
  }
  // git runs with a clean environment of its own: the made-up home, no global or system settings of the machine it happens to run on
  const gitEnv = {
    PATH: '/usr/bin:/bin',
    HOME: userHome,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    LANG: 'C.UTF-8',
  };
  Bun.spawnSync(['git', 'init', '-q', '.'], { cwd: project, env: gitEnv });
  writeFileSync(join(project, 'README.md'), '# made-up project\n');
  Bun.spawnSync(['git', 'add', '.'], { cwd: project, env: gitEnv });
  Bun.spawnSync(
    ['git', '-c', 'user.email=matrix@example.test', '-c', 'user.name=matrix', 'commit', '-q', '-m', 'init'],
    { cwd: project, env: gitEnv },
  );

  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: userHome,
    FY_PORT: String(port),
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    // a diagnostic switch (HM_FY_HOME=1): name the state home in the daemon's environment, so a ferret's pane carries it too
    ...(process.env.HM_FY_HOME === '1' || named ? { FY_HOME: fyHome } : {}),
  };

  let child: ReturnType<typeof Bun.spawn> | undefined;
  let daemonLogFile = '';
  let serial = 0;

  const world: World = {
    root,
    userHome,
    fyHome,
    project,
    bin,
    install,
    port,
    url,
    env,
    logs,
    log: say,
    pid: () => child?.pid ?? 0,
    installBuild: installFrom,
    installedSha256: () => ({ ...installed }),
    daemonLog: () => (daemonLogFile !== '' && existsSync(daemonLogFile) ? readFileSync(daemonLogFile, 'utf8') : ''),
    async startDaemon(tag) {
      daemonLogFile = join(logs, `${tag}-${String(++serial)}.daemon.log`);
      const started = now();
      const handle = Bun.spawn(['setsid', join(install, 'fyd')], {
        cwd: project,
        env,
        stdin: 'ignore',
        stdout: Bun.file(daemonLogFile),
        stderr: Bun.file(daemonLogFile),
      });
      child = handle;
      handle.unref();
      for (;;) {
        const text = world.daemonLog();
        if (/\bfyd \S+ ready \(/u.test(text)) {
          // the process that answers is the program that was installed: its executable's hash, read from the running process itself
          const pid = handle.pid;
          const exeSha256 = existsSync(`/proc/${String(pid)}/exe`) ? sha256File(`/proc/${String(pid)}/exe`) : '';
          if (exeSha256 === '' || exeSha256 !== installed.fyd)
            throw new RigFault(
              `the running daemon (pid ${String(pid)}) has sha256 ${exeSha256.slice(0, 16) || 'none'}, the installed fyd has ${(installed.fyd ?? '').slice(0, 16)}`,
            );
          // The relay switch in this process's environment is NOT inherited by a daemon that a `fy` command starts again (measured:
          // 'fyd --port N' with a sanitized environment dialled the live relay). The file is: a relay entry that is switched off is never
          // asked for, whoever starts the daemon. Written as soon as the home exists, before any `fy` command can restart it.
          const connections = join(fyHome, 'config', 'connections.yaml');
          if (!existsSync(connections)) {
            mkdirSync(join(fyHome, 'config'), { recursive: true });
            writeFileSync(connections, 'relay:\n  - source: discovery\n    enabled: false\n');
          }
          return { ready: true, ms: now() - started, log: daemonLogFile, pid, exeSha256 };
        }
        if (handle.exitCode !== null || now() - started > 180_000)
          return { ready: false, ms: now() - started, log: daemonLogFile, pid: handle.pid, exeSha256: '' };
        await sleep(250);
      }
    },
    async stopDaemon(signal = 'SIGTERM') {
      const handle = child;
      if (handle === undefined) return true;
      const pid = handle.pid;
      const cmdline = existsSync(`/proc/${String(pid)}/cmdline`)
        ? readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8')
        : '';
      if (cmdline !== '' && !/fyd/u.test(cmdline))
        throw new Error(`pid ${String(pid)} is not a fyd (${cmdline.slice(0, 80)}): not signalling it`);
      // and it is OUR fyd (the install folder of this world), not a process that took the pid number
      const exe = existsSync(`/proc/${String(pid)}/exe`)
        ? readlinkSync(`/proc/${String(pid)}/exe`).replace(' (deleted)', '')
        : '';
      if (exe !== '' && exe !== join(install, 'fyd'))
        throw new Error(`pid ${String(pid)} runs ${exe}, not this world's fyd: not signalling it`);
      if (cmdline !== '') process.kill(pid, signal);
      const from = now();
      while (existsSync(`/proc/${String(pid)}`) && now() - from < 90_000) await sleep(200);
      // `setsid` runs the daemon as the child: wait for the whole group to leave
      const gone = !existsSync(`/proc/${String(pid)}`);
      child = undefined;
      return gone;
    },
    fy(args, opts = {}) {
      const run = Bun.spawnSync([join(bin, 'fy'), ...args], {
        cwd: project,
        env: { ...env, ...(opts.env ?? {}) },
        stdin: opts.input === undefined ? 'ignore' : new TextEncoder().encode(opts.input),
        timeout: opts.timeoutMs ?? 120_000,
      });
      return { code: run.exitCode ?? 99, out: run.stdout.toString(), err: run.stderr.toString() };
    },
    async api(method, route, body) {
      const token = readFileSync(join(fyHome, 'state/gate/admin-token'), 'utf8').trim();
      const answer = await fetch(`${url}${route}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-fy-request-id': crypto.randomUUID(),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await answer.text();
      let json: Json = {};
      try {
        const parsed: unknown = JSON.parse(text);
        if (Array.isArray(parsed)) json = { items: parsed };
        else if (typeof parsed === 'object' && parsed !== null) json = parsed as Json;
      } catch {
        /* not json */
      }
      return { status: answer.status, text, json };
    },
    async writeConfig(file, body) {
      const put = await world.api('PUT', '/v1/config/file', { path: file, text: body });
      if (put.status >= 300) throw new Error(`config ${file}: ${String(put.status)} ${put.text.slice(0, 300)}`);
      const pending = (put.json.pending ?? {}) as Json;
      const etag =
        typeof pending.etag === 'string'
          ? pending.etag
          : put.json.outcome === 'held' && typeof put.json.etag === 'string'
            ? put.json.etag
            : undefined;
      if (etag !== undefined) await world.api('POST', '/v1/config/confirm', { path: file, etag });
    },
  };
  return world;
};

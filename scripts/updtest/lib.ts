// Scratch harness for the "update a real 5.0 data folder" test (task F13783). Never a product file.
// Everything lives under UT_ROOT (default /home/kirin/updtest); nothing here touches the real ~/.ferretry.
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const U = process.env.UT_ROOT ?? '/home/kirin/updtest';
/** Where the worktrees of the releases live (a run may keep its own folders under UT_ROOT but share the trees). */
export const TREE_DIR = process.env.UT_TREES ?? U;
export const HOME = process.env.UT_HOME ?? join(U, 'home');
export const USER_HOME = join(U, 'userhome');
export const BIN = join(U, 'bin');
export const PROJ = join(U, 'project');
export const PROJ2 = join(U, 'project2');
export const LOGS = join(U, 'logs');
export const INV = join(U, 'inv');
export const PORT = Number(process.env.UT_PORT ?? 7491);
export const URL = `http://127.0.0.1:${PORT}`;
/** A tree key is any name whose worktree is $UT_TREES/wt-<key> (see addtree.sh). */
export type TreeKey = string;
export const TREES = new Proxy({} as Record<string, string>, { get: (_t, key) => join(TREE_DIR, `wt-${String(key)}`) });

export const sha = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
export const sha8 = (data: string | Uint8Array): string => sha(data).slice(0, 8);
export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
export const say = (line: string): void => {
  const stamp = new Date().toISOString().slice(11, 19);
  console.log(`[${stamp}] ${line}`);
};

/** The fake secret values this test seeds (obviously fake; never anything real). */
export const FAKE = { A: 'fake-secret-value-1', TALK: 'fake-talk-token-2', PROJ: 'fake-project-secret-3' } as const;

export interface Ran {
  readonly code: number;
  /** standard output only: what is parsed and hashed */
  readonly out: string;
  /** standard error (warnings and the like) */
  readonly err: string;
}

export function run(cmd: readonly string[], opts: { cwd?: string; env?: Record<string, string>; input?: string; timeoutMs?: number } = {}): Ran {
  const child = Bun.spawnSync([...cmd], {
    cwd: opts.cwd,
    env: opts.env ?? (process.env as Record<string, string>),
    stdin: opts.input === undefined ? 'ignore' : new TextEncoder().encode(opts.input),
    timeout: opts.timeoutMs ?? 120_000,
  });
  return { code: child.exitCode ?? 99, out: child.stdout.toString(), err: child.stderr.toString() };
}

const bunOf: Partial<Record<TreeKey, string>> = {};
/** The bun of a tree's own dev shell (each release pins its own toolchain). */
export function bunFor(tree: TreeKey): string {
  const known = bunOf[tree];
  if (known !== undefined) return known;
  const child = Bun.spawnSync(['direnv', 'exec', TREES[tree], 'which', 'bun'], { cwd: TREES[tree] });
  const path = child.stdout.toString().trim().split('\n').pop() ?? '';
  if (!path.startsWith('/')) throw new Error(`no bun for ${tree}: ${child.stderr.toString().slice(0, 300)}`);
  bunOf[tree] = path;
  return path;
}

/** The environment of the daemon and of `fy`: a synthetic user home, the fake `claude` first on PATH, nothing from the network. */
export function envFor(): Record<string, string> {
  return {
    PATH: `${BIN}:/usr/bin:/bin`,
    HOME: USER_HOME,
    FY_HOME: HOME,
    FY_PORT: String(PORT),
    ...(process.env.UT_BASHENV === undefined ? {} : { BASH_ENV: process.env.UT_BASHENV }),
    FY_URL: URL,
    LANG: 'C.UTF-8',
    ...(process.env.UT_TERM === undefined ? {} : { TERM: process.env.UT_TERM }),
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    ...(process.env.UT_NODE_CA === undefined ? {} : { NODE_EXTRA_CA_CERTS: process.env.UT_NODE_CA }),
    ...(process.env.UT_PREVIEW === '1' ? { FY_PREVIEW_INSTANCE: '1' } : {}),
  };
}

/** One `fy` call of a tree's own client, as the owner at the machine. */
export function fy(tree: TreeKey, args: readonly string[], input?: string, cwd: string = PROJ): Ran {
  // UT_CBIN names a folder holding the COMPILED `fy` and `fyd` (run-codex-proof.sh with UT_COMPILED=1): they replace the source programs
  const argv = process.env.UT_CBIN === undefined ? [bunFor(tree), join(TREES[tree], 'packages/cli/bin/fy.ts')] : [join(process.env.UT_CBIN, 'fy')];
  return run([...argv, ...args], {
    cwd,
    env: (() => { const e = envFor(); if (process.env.UT_NOURL === "1") delete (e as Record<string, string | undefined>).FY_URL; return e; })(),
    ...(input === undefined ? {} : { input }),
  });
}

export async function call(method: string, route: string, body?: unknown): Promise<{ status: number; text: string; json: any }> {
  const token = readFileSync(join(HOME, 'state/gate/admin-token'), 'utf8').trim();
  const response = await fetch(`${URL}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-fy-request-id': crypto.randomUUID() },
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
}

// ---- the daemon process -------------------------------------------------------------------------------------------

const pidFile = (): string => join(U, 'daemon.pid');
const alive = (pid: number): boolean => existsSync(`/proc/${pid}`);
const cmdline = (pid: number): string => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
  } catch {
    return '';
  }
};

export interface Started {
  readonly pid: number;
  readonly ready: boolean;
  readonly exited: boolean;
  readonly log: string;
  readonly ms: number;
}

/** Starts `fyd` of a tree on the shared home, detached (it outlives this script), and waits for "ready" or an exit. */
export async function startDaemon(tag: string, tree: TreeKey): Promise<Started> {
  mkdirSync(LOGS, { recursive: true });
  const log = join(LOGS, `${tag}-${Date.now()}.daemon.log`);
  const fd = openSync(log, 'w');
  const started = Date.now();
  const child = Bun.spawn(['setsid', 'timeout', '2400', ...(process.env.UT_CBIN === undefined ? [bunFor(tree), join(TREES[tree], 'packages/core/kernel/host/fyd.ts')] : [join(process.env.UT_CBIN, 'fyd')])], {
    cwd: TREES[tree],
    env: envFor(),
    stdin: 'ignore',
    stdout: fd,
    stderr: fd,
  });
  child.unref();
  closeSync(fd);
  writeFileSync(pidFile(), `${child.pid}\n`);
  say(`started ${tree} fyd as pid ${child.pid}; log ${log}`);
  for (;;) {
    const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
    if (/\bfyd \S+ ready \(/u.test(text)) {
      // relay off in the FILE as well as in the environment (a home must not hold a config/ folder before its first boot): write it now, live, then read the log back
      mkdirSync(join(HOME, 'config'), { recursive: true });
      writeFileSync(join(HOME, 'config/connections.yaml'), `direct:\n  host: 127.0.0.1\n  port: ${PORT}\nrelay:\n  - source: discovery\n    enabled: false\ntunnel:\n  enabled: false\nwebrtc:\n  enabled: false\n`);
      await sleep(5000);
      const after = readFileSync(log, 'utf8');
      const dialled = /dialling the relay/iu.test(after);
      say(`relay check: switched-off line ${/discovery relay entry is switched off/iu.test(after) ? 'SEEN' : 'NOT seen'}; dialling-the-relay line ${dialled ? 'SEEN (stopping)' : 'not seen'}`);
      if (dialled) { process.kill(child.pid, 'SIGTERM'); throw new Error('the daemon dialled the relay: stopped'); }
      return { pid: child.pid, ready: true, exited: false, log, ms: Date.now() - started };
    }
    if (!alive(child.pid) || child.exitCode !== null) return { pid: child.pid, ready: false, exited: true, log, ms: Date.now() - started };
    if (Date.now() - started > 180_000) return { pid: child.pid, ready: false, exited: false, log, ms: Date.now() - started };
    await sleep(300);
  }
}

/** Sends `signal` to the daemon pid this harness recorded (after checking it is a fyd), waits for the exit. */
export async function stopDaemon(signal: 'SIGTERM' | 'SIGKILL'): Promise<{ pid: number; exited: boolean; ms: number }> {
  const pid = Number(readFileSync(pidFile(), 'utf8').trim());
  if (!alive(pid)) return { pid, exited: true, ms: 0 };
  if (!/fyd(\.ts)?(\0| |$)/u.test(cmdline(pid))) throw new Error(`pid ${pid} is not a fyd (${cmdline(pid).slice(0, 80)}): not signalling it`);
  const started = Date.now();
  process.kill(pid, signal);
  while (alive(pid) && Date.now() - started < 90_000) await sleep(200);
  return { pid, exited: !alive(pid), ms: Date.now() - started };
}

// ---- the world the daemon needs --------------------------------------------------------------------------------

export function prepWorld(): void {
  for (const dir of [U, LOGS, INV, BIN, USER_HOME, PROJ, PROJ2, join(USER_HOME, '.claude')]) mkdirSync(dir, { recursive: true });
  const fake = join(TREES[process.env.UT_FAKE_FROM ?? 'new2'] as string, 'packages/plugins/logins/tests/support/fake-claude-tui.sh');
  copyFileSync(fake, join(BIN, 'claude'));
  chmodSync(join(BIN, 'claude'), 0o755);
  for (const tool of ['git', 'tmux']) {
    const found = Bun.which(tool);
    if (found === null) throw new Error(`${tool} is needed`);
    if (!existsSync(join(BIN, tool))) symlinkSync(found, join(BIN, tool));
  }
  for (const dir of [PROJ, PROJ2]) {
    if (!existsSync(join(dir, '.git'))) {
      run(['git', 'init', '-q', '.'], { cwd: dir });
      writeFileSync(join(dir, 'README.md'), `# ${dir}\n`);
      run(['git', 'add', '.'], { cwd: dir });
      run(['git', '-c', 'user.email=ut@example.test', '-c', 'user.name=ut', 'commit', '-q', '-m', 'init'], { cwd: dir });
    }
  }
  // The host's own (synthetic) Claude sign-in, as the SIT tests plant it: a `host`-store login imports it in place.
  const cred = join(USER_HOME, '.claude', '.credentials.json');
  if (!existsSync(cred)) {
    writeFileSync(
      cred,
      JSON.stringify({ claudeAiOauth: { accessToken: 'fake-e2e-access', refreshToken: 'fake-e2e-refresh', expiresAt: Date.now() + 3_600_000 * 24 * 30, scopes: ['user:inference'] } }),
      { mode: 0o600 },
    );
  }
}

// ---- file listing: the second view of the folder ------------------------------------------------------------------

/** `path<TAB>type<TAB>size<TAB>sha8` of every entry under `root` (symlinks listed by target, never followed). */
export function listFolder(root: string): string[] {
  const rows: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const rel = path.slice(root.length + 1);
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        rows.push(`${rel}/\td\t-\t-`);
        walk(path);
      } else if (stat.isFile()) {
        rows.push(`${rel}\tf\t${stat.size}\t${sha8(readFileSync(path))}`);
      } else {
        rows.push(`${rel}\t${stat.isSymbolicLink() ? 'l' : 'o'}\t-\t-`);
      }
    }
  };
  walk(root);
  return rows;
}

export const appendLog = (file: string, text: string): void => appendFileSync(file, text);

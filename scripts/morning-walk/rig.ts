/**
 * THE MORNING-WALK RIG (a scratch driver; nothing of the product changes). Shared by `machine.ts` (walker A) and walker B.
 *
 * What is REAL: the COMPILED `fyd` and `fy` (built by `scripts/release/compile.sh`, as the SIT and the release do), the real signed
 * app (`vite build` + the real release signer, served under https://ferretry.pages.dev by a local TLS front and Chrome's own
 * resolver rules, so passkeys bind to the origin the daemon accepts), real Chrome with a virtual passkey, pairing, unlock,
 * database, events, tmux, terminals.
 * What is NOT real: Claude itself. The servers have no `claude` and no login; a ferret's pane runs the STAND-IN
 * (`scripts/morning-walk/standin.ts`) that writes a transcript shaped like Claude Code's. Say so in every result.
 *
 * Everything runs in a throwaway home (`/tmp/mw-<random>/<machine>/h`), on free ports, and ends only the PIDs this process
 * started (never a pattern kill). Made-up names only; no secret, pairing code or token is ever printed (`scrub`).
 *
 * Usage (from a script):
 *   const rig = await startRig({ out, machines: ['Alpha'] });
 *   const m = await rig.startMachine('Alpha');
 *   const p = await rig.openApp(m, 'phone');           // 390x844, paired and unlocked
 *   await rig.step('S1', 'start', async () => { ...; await rig.shot(p, 'S1-first'); });
 *   await rig.stop();
 */
import { randomBytes } from 'node:crypto';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { type Browser, type BrowserContext, type CDPSession, type Page, chromium } from 'playwright-core';
import { buildSite, serveSite } from './site.ts';

/** The production app origin (build = normal). The preview build uses PREVIEW_APP. */
export const APP = process.env.MW_APP ?? 'https://ferretry.pages.dev';
export const PREVIEW_APP = 'https://ferretry-v5.pages.dev';
export type BuildKind = 'preview' | 'normal';
const ROOT = resolve(import.meta.dir, '../..');
const HERE = import.meta.dir;
export const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

// ── made-up secret value for the stand-in's login; never printed ──────────────────────────────────────────────────────────
const SENSITIVE: string[] = [];
export const scrub = (text: string): string =>
  SENSITIVE.reduce((out, value) => (value === '' ? out : out.split(value).join('[value]')), text);
export const flat = (text: string): string => text.replace(/\s+/gu, ' ').trim();

// ── types ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Machine {
  readonly name: string;
  readonly parent: string;
  readonly home: string;
  /** Where the daemon listens now (changes when it restarts on a free port). */
  url: string;
  /** The stable https name the app dials (a front forwards it to `url`). */
  alias: string;
  token: string;
  daemonId: string;
  child: ChildProcess;
  readonly logFile: string;
  /** A real git project folder the ferrets work in (a ferret never starts in a temporary folder). */
  readonly project: string;
  /** Environment of the daemon, kept for a restart. */
  readonly env: Record<string, string>;
}
export interface Phone {
  readonly tag: string;
  readonly view: ViewName;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly authenticatorId: string;
  /** Console errors, page errors and failed or >= 400 requests seen since the last `takeProblems`. */
  problems: string[];
  /** Everything seen since the phone opened (never cleared). */
  allProblems: string[];
}
export type ViewName = 'phone' | 'desktop';
export const VIEWS: Record<ViewName, { w: number; h: number; phone: boolean }> = {
  phone: { w: 390, h: 844, phone: true },
  desktop: { w: 1280, h: 900, phone: false },
};
export type Verdict = 'SEEN' | 'BROKEN' | 'NOT SEEN';
export interface StepResult {
  readonly id: string;
  readonly name: string;
  verdict: Verdict;
  readonly notes: string[];
  readonly pictures: string[];
  readonly started: number;
  seconds: number;
}
/** What a step's body may call to say what it saw. `seen` records evidence, `broken` a fault, `notSeen` something it could not reach. */
export interface StepApi {
  seen(note: string): void;
  broken(note: string): void;
  notSeen(note: string): void;
  picture(file: string): void;
  /** `ok` → seen(note) else broken(note). Returns ok. */
  check(ok: boolean, note: string): boolean;
}

export interface RestartOptions {
  /** 'term' (default: what a service manager's stop sends) or 'kill'. */
  readonly mode?: 'term' | 'kill';
  /**
   * Replace the daemon binary the way the standalone updater does (docs/updating.md, "The standalone binary", step 5): the new
   * file is written beside the live one as `.new`, the live one is hard-linked as `.previous`, then `.new` is renamed over it.
   * Here the "new" release is the SAME build (copy of itself), which is what S12 asks for.
   */
  readonly swapBinary?: boolean;
  /** Runs while the daemon is DOWN (after it stopped, before it boots again): the one moment a store may be edited. */
  readonly whileDown?: () => void | Promise<void>;
}

export interface Rig {
  readonly build: BuildKind;
  /** The origin the app is served under for this build. */
  readonly app: string;
  readonly out: string;
  readonly pictures: string;
  readonly work: string;
  readonly sha: string;
  readonly log: (line: string) => void;
  startMachine(name: string, options?: { readonly extraFiles?: Record<string, string>; /** never set up: no login, no runtime, no secret (first-run setup is still to be done) */ readonly bare?: boolean }): Promise<Machine>;
  /** Ends the daemon by its own PID and starts the same binary over the same home again; the alias stays. */
  restartMachine(machine: Machine, options?: RestartOptions): Promise<void>;
  /** Pairs ANOTHER machine into a phone that is already paired with one (the same browser profile). */
  pairInto(phone: Phone, machine: Machine): Promise<void>;
  api(
    machine: Machine,
    method: string,
    path: string,
    body?: unknown,
    ferretToken?: string,
  ): Promise<{ status: number; text: string }>;
  /** Runs the compiled `fy` against `machine` as the owner at the machine (or as a ferret when `sessionToken` is given). */
  fy(
    machine: Machine,
    args: readonly string[],
    options?: { readonly sessionToken?: string; readonly timeoutMs?: number },
  ): Promise<{ code: number; out: string; err: string }>;
  /** A single executable file that runs the compiled `fy` against `machine` as its owner (for a script that takes "the fy command"). */
  fyCommand(machine: Machine): string;
  openApp(machine: Machine, view: ViewName): Promise<Phone>;
  shot(phone: Phone, name: string): Promise<string>;
  /** Both viewports: a picture at 390 and one at 1280 of the same route, each in its own paired phone (opened on demand). */
  takeProblems(phone: Phone): string[];
  startFerret(
    machine: Machine,
    options: { readonly name: string; readonly brief: string; readonly sessionToken?: string },
  ): Promise<string>;
  sayAs(
    machine: Machine,
    ferretId: string,
    text: string,
    from?: string,
  ): Promise<{ code: number; out: string; err: string }>;
  ferrets(machine: Machine): Promise<readonly { id: string; name?: string; state?: string; parent?: string | null }[]>;
  waitFor(what: string, test: () => Promise<boolean> | boolean, ms?: number, every?: number): Promise<boolean>;
  step(id: string, name: string, body: (api: StepApi) => Promise<void>): Promise<StepResult>;
  readonly results: StepResult[];
  report(): string;
  stop(): Promise<void>;
}

// ── the rig ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface RigOptions {
  /** Where pictures, the driver log and results.json go. */
  readonly out: string;
  /** Names of the machines (a name is also its https alias: `<name>.test`). Only used for the certificate's names. */
  readonly machines?: readonly string[];
  /**
   * Which build is walked. `preview` (the DEFAULT, the owner's morning build, fy5): compiled with FY_TRY_INSTANCE=1 and
   * FY_HOSTED_APP_ORIGIN=https://ferretry-v5.pages.dev, started with FY_PREVIEW_INSTANCE=1 on port 7457, no passkey.
   * `normal`: the ordinary build (passkey, any port). On a server only; 7457 is the owner's on the computer he works on.
   */
  readonly build?: BuildKind;
  /** Directory with `fy` and `fyd` already compiled (else they are compiled into the per-sha cache). */
  readonly bin?: string;
}

const hostSuffix = (): string => {
  const arch = spawnSync('uname', ['-m'], { encoding: 'utf8' }).stdout.trim();
  return arch === 'aarch64' || arch === 'arm64' ? 'linux-arm64' : 'linux-x64-baseline';
};

const git = (...args: string[]): string => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout.trim();

export async function startRig(options: RigOptions): Promise<Rig> {
  const build: BuildKind = options.build ?? (process.env.MW_BUILD === 'normal' ? 'normal' : 'preview');
  const app = build === 'preview' ? PREVIEW_APP : APP;
  const out = resolve(options.out);
  const pictures = join(out, 'pictures');
  mkdirSync(pictures, { recursive: true });
  const work = `/tmp/mw-${randomBytes(3).toString('hex')}`;
  mkdirSync(work, { recursive: true, mode: 0o700 });
  const sha = git('rev-parse', 'HEAD');
  const logFile = join(out, 'driver.log');
  const log = (line: string): void => {
    const text = `[${new Date().toISOString().slice(11, 19)}] ${scrub(line)}`;
    console.log(text);
    appendFileSync(logFile, `${text}\n`);
  };
  log(`rig start; build ${build} (app ${app}); sha ${sha}; out ${out}; work ${work}`);

  const cache = join(process.env.MW_CACHE ?? join(homedir(), '.cache', 'morning-walk'), `${sha}-${build}`);
  mkdirSync(cache, { recursive: true });

  // 1. the compiled binaries (scripts/release/compile.sh, only this host's target; cached per sha)
  const suffix = hostSuffix();
  const bin = options.bin ?? join(cache, 'bin');
  const built = (name: string): string => join(bin, `${name}-${suffix}`);
  if (!existsSync(built('fy')) || !existsSync(built('fyd'))) {
    log(`compiling fy and fyd for ${suffix} (compile.sh) into ${bin}`);
    const t0 = Date.now();
    const compiled = spawnSync('bash', ['./scripts/release/compile.sh'], {
      cwd: ROOT,
      env: {
        ...process.env,
        COMPILE_TARGETS: suffix,
        COMPILE_OUTDIR: bin,
        ...(build === 'preview' ? { FY_HOSTED_APP_ORIGIN: PREVIEW_APP, FY_TRY_INSTANCE: '1' } : {}),
      },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (compiled.status !== 0 || !existsSync(built('fy')) || !existsSync(built('fyd')))
      throw new Error(`compile.sh failed (${compiled.status}): ${(compiled.stdout + compiled.stderr).slice(-1500)}`);
    log(`compiled in ${Math.round((Date.now() - t0) / 1000)} s`);
  } else log(`compiled binaries reused from ${bin}`);
  // An installed set: the executables side by side under their product names (the daemon finds its `fy` beside itself; with the
  // release's own file names it cannot, and git-accounts then refuses every ferret launch). A copy per run, so a binary swap (S12) never
  // touches the cache.
  const runBin = join(work, 'bin');
  mkdirSync(runBin, { recursive: true });
  for (const name of ['fy', 'fyd', 'fyd-browser-worker', 'fyw']) {
    if (existsSync(built(name))) {
      copyFileSync(built(name), join(runBin, name));
      chmodSync(join(runBin, name), 0o755);
    }
  }
  const fyBin = join(runBin, 'fy');
  const fydBin = join(runBin, 'fyd');

  // 2. the stand-in `claude` shim (first on the daemon's PATH)
  const shimDir = join(work, 'shim');
  mkdirSync(shimDir, { recursive: true });
  const shim = join(shimDir, 'claude');
  const namedDir = join(work, 'named');
  mkdirSync(namedDir, { recursive: true });
  const named = join(namedDir, 'claude');
  symlinkSync(process.execPath, named);
  const startDelay =
    Number(
      process.argv.includes('--start-delay')
        ? process.argv[process.argv.indexOf('--start-delay') + 1]
        : (process.env.MW_START_DELAY ?? 0),
    ) || 0;
  // The daemon asks `claude --help` whether Auto permission mode exists (autoPermissionModeRefusal) before it starts an Auto ferret;
  // the shim answers that one question the way the real program words it, and runs the stand-in for everything else.
  writeFileSync(
    shim,
    [
      '#!/bin/sh',
      ...(process.argv.includes('--real-claude')
        ? [`exec '${process.argv[process.argv.indexOf('--real-claude') + 1]}' "$@"`]
        : []),
      `[ "\${1:-}" = auth ] && [ -f '${process.cwd()}/packages/plugins/logins/tests/support/fake-claude-tui.sh' ] && exec sh '${process.cwd()}/packages/plugins/logins/tests/support/fake-claude-tui.sh' "$@"`,
      'case "${1:-}" in',
      '  --help|-h)',
      `    printf 'Usage: claude [options] [command] [prompt]\\n\\nOptions:\\n  --permission-mode <mode>  Permission mode to use for the session (choices: "acceptEdits", "auto", "bypassPermissions", "default", "dontAsk", "plan")\\n  -v, --version  Output the version number\\n'`,
      '    exit 0 ;;',
      'esac',
      // a real Claude Code needs seconds to show its prompt: --start-delay N (or MW_START_DELAY) makes the stand-in as slow to start
      ...(startDelay > 0 ? [`sleep ${startDelay}`] : []),
      // exec a link NAMED claude: the pane's program is then called `claude` as a real one is (not `bun`); not in shimDir, where the shim itself is claude
      `exec '${named}' '${join(HERE, 'standin.ts')}' "$@"`,
      '',
    ].join('\n'),
  );
  chmodSync(shim, 0o755);

  // 3. the signed app, then a TLS front under the production origin's name
  const t1 = Date.now();
  // the app is built for the origin it is served under (its release key follows the origin; the daemon tells it per machine whether it is a test build)
  if (build === 'preview') process.env.FY_HOSTED_APP_ORIGIN = PREVIEW_APP;
  const site = await buildSite('off', join(cache, 'dist'));
  const plain = serveSite(site.files);
  const key = join(work, 'k.pem');
  const cert = join(work, 'c.pem');
  const san = [
    'DNS:ferretry.pages.dev',
    'DNS:ferretry-v5.pages.dev',
    'DNS:*.test',
    ...(options.machines ?? []).map(n => `DNS:${n.toLowerCase()}.test`),
  ].join(',');
  spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '2',
      '-subj',
      `/CN=${new URL(app).host}`,
      '-addext',
      `subjectAltName=${san}`,
    ],
    { stdio: 'ignore' },
  );
  const tls = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { key: Bun.file(key), cert: Bun.file(cert) },
    fetch: async request => {
      const url = new URL(request.url);
      const upstream = await fetch(`http://127.0.0.1:${plain.port}${url.pathname}${url.search}`, {
        headers: { 'accept-encoding': 'identity' },
      });
      const headers = new Headers(upstream.headers);
      headers.delete('content-length');
      return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers });
    },
  });
  log(
    `app served: signed release of ${site.files.size} files in ${Math.round((Date.now() - t1) / 1000)} s; TLS front on 127.0.0.1:${tls.port} standing in for ${app}`,
  );

  // 4. Chrome
  const executablePath =
    Bun.which('google-chrome') ?? Bun.which('chromium') ?? Bun.which('chromium-browser') ?? undefined;
  if (executablePath === undefined) throw new Error('no Chrome on this server');
  const browser: Browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      `--host-resolver-rules=MAP ${new URL(app).host} 127.0.0.1:${tls.port}, MAP *.test 127.0.0.1, MAP *.workers.dev 127.0.0.1, MAP *.trycloudflare.com 127.0.0.1`,
      '--allow-running-insecure-content',
      '--ignore-certificate-errors',
      '--disable-features=HttpsUpgrades,AutoupgradeMixedContent,MixedContentAutoupgrade,LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults',
    ],
  });
  log(`Chrome ${browser.version()}`);

  const projectsRoot = join(process.env.HOME ?? homedir(), `mw-projects-${randomBytes(3).toString('hex')}`);
  const machines: Machine[] = [];
  const fronts: ReturnType<typeof Bun.serve>[] = [];
  const phones: Phone[] = [];
  const results: StepResult[] = [];
  let shotNo = 0;

  // ── daemon plumbing ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const api: Rig['api'] = async (machine, method, path, body, ferretToken) => {
    const response = await fetch(`${machine.url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${ferretToken ?? machine.token}`,
        'content-type': 'application/json',
        'x-ferretry-client': 'cli',
        ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  };

  const fy: Rig['fy'] = async (machine, args, opts) => {
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: join(machine.parent, 'user-home'),
      FY_HOME: machine.home,
      LANG: 'C.UTF-8',
      NO_COLOR: '1',
      FY_UPDATE_CHECK: 'off',
      ...(opts?.sessionToken === undefined ? {} : { FY_SESSION_TOKEN: opts.sessionToken }),
    };
    const child = Bun.spawn([fyBin, ...args], {
      cwd: machine.parent,
      env,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: opts?.timeoutMs ?? 60_000,
      killSignal: 'SIGTERM',
    });
    const [o, e, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, out: scrub(o), err: scrub(e) };
  };

  /** The preview build listens on 7457 only: wait (up to 20 min) while another run on this server holds it, so two walks never collide. */
  const waitPreviewPortFree = async (): Promise<void> => {
    if (build !== 'preview') return;
    const busy = (): Promise<boolean> =>
      new Promise(done => {
        const s = createConnection({ host: '127.0.0.1', port: 7457 });
        s.once('connect', () => (s.destroy(), done(true)));
        s.once('error', () => done(false));
      });
    const until = Date.now() + 20 * 60_000;
    let said = false;
    while (Date.now() < until && (await busy())) {
      if (!said) log('port 7457 is held by another run on this server: waiting for it');
      said = true;
      await sleep(5000);
    }
  };
  const bootDaemon = async (machine: Machine): Promise<void> => {
    await waitPreviewPortFree();
    const child = spawn(fydBin, [], { cwd: machine.parent, env: machine.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let seen = '';
    let ready = false;
    const pump = (chunk: Buffer): void => {
      const text = chunk.toString();
      appendFileSync(machine.logFile, text);
      seen += text;
      if (/\bfyd \S+ ready \(/u.test(seen)) ready = true;
    };
    child.stdout?.on('data', pump);
    child.stderr?.on('data', pump);
    const until = Date.now() + 240_000;
    while (!ready && Date.now() < until) {
      if (child.exitCode !== null) throw new Error(`daemon ${machine.name} exited: ${scrub(seen.slice(-1500))}`);
      await sleep(200);
    }
    if (!ready) throw new Error(`daemon ${machine.name} was not ready: ${scrub(seen.slice(-1500))}`);
    const run = JSON.parse(readFileSync(join(machine.home, 'run', 'daemon.json'), 'utf8')) as {
      host: string;
      port: number;
    };
    machine.child = child;
    machine.url = `http://${run.host}:${run.port}`;
    let token = '';
    for (let i = 0; i < 200 && token === ''; i += 1) {
      try {
        token = readFileSync(join(machine.home, 'state', 'gate', 'admin-token'), 'utf8').trim();
      } catch {
        await sleep(100);
      }
    }
    if (token === '') throw new Error(`daemon ${machine.name} minted no admin token`);
    machine.token = token;
    SENSITIVE.push(token);
    await sleep(1500); // the warden token follows the admin token
  };

  const front = (machine: Machine): void => {
    type Data = { path: string; protocols: string[]; up?: WebSocket; queue: (string | ArrayBuffer | Uint8Array)[] };
    const server = Bun.serve<Data>({
      hostname: '127.0.0.1',
      port: 0,
      tls: { key: Bun.file(key), cert: Bun.file(cert) },
      async fetch(request, srv) {
        const url = new URL(request.url);
        const path = `${url.pathname}${url.search}`;
        if ((request.headers.get('upgrade') ?? '').toLowerCase() === 'websocket') {
          const protocols = (request.headers.get('sec-websocket-protocol') ?? '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);
          if (srv.upgrade(request, { data: { path, protocols, queue: [] } })) return undefined;
          return new Response('upgrade failed', { status: 400 });
        }
        const headers = new Headers(request.headers);
        headers.delete('host');
        try {
          const upstream = await fetch(`${machine.url}${path}`, {
            method: request.method,
            headers,
            body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(),
            redirect: 'manual',
          });
          const outHeaders = new Headers(upstream.headers);
          outHeaders.delete('content-length');
          outHeaders.delete('content-encoding');
          return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: outHeaders });
        } catch {
          return new Response('the daemon is not answering', { status: 502 });
        }
      },
      websocket: {
        open(ws) {
          const up = new WebSocket(`${machine.url.replace('http', 'ws')}${ws.data.path}`, {
            protocols: ws.data.protocols,
            headers: { origin: app },
          } as never);
          up.binaryType = 'arraybuffer';
          ws.data.up = up;
          up.onopen = () => {
            for (const m of ws.data.queue) up.send(m as never);
            ws.data.queue = [];
          };
          up.onmessage = event => ws.send(event.data as never);
          up.onclose = () => ws.close();
          up.onerror = () => ws.close();
        },
        message(ws, message) {
          if (ws.data.up?.readyState === 1) ws.data.up.send(message as never);
          else ws.data.queue.push(message as never);
        },
        close(ws) {
          ws.data.up?.close();
        },
      },
    });
    machine.alias = `https://${machine.name.toLowerCase()}.test:${server.port}`;
    fronts.push(server);
  };

  /** The configuration that lets the daemon start a ferret: a login naming a made-up secret, a plain profile, a default runtime. */
  /**
   * The harness files are written into the home BEFORE the first boot, as the talking ferret of the bad-network rig does: plugins are
   * read at boot, and a restart right after an API write can interrupt the fleet apply that write started (it leaves a stale
   * `fleet/.fy-fleet-apply.lock` and every launch is then refused: "its auto launch could not be checked").
   */
  const seedConfig = (home: string, extra: Record<string, string>): void => {
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(home, 'config', path)), { recursive: true, mode: 0o700 });
      writeFileSync(join(home, 'config', path), text, { mode: 0o600 });
    };
    // --work off: a fresh home's default (Board and Agenda plugins off), the way the owner uses 5.0 now
    if (!(process.argv.includes('--work') && process.argv[process.argv.indexOf('--work') + 1] === 'off'))
      put('plugins.yaml', 'work: on\n');
    put('harness-claude-code.yaml', process.argv.includes('--channels-on') ? 'permissionMode: auto\nchannels: true\n' : 'permissionMode: auto\nchannels: false\n');
    put(
      'logins/walk.yaml',
      'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:WALK_STANDIN_TOKEN}\n',
    );
    put('runtimes.yaml', 'defaultRuntime: claude-default\nautoResume: false\n');
    put('connections.yaml', 'relay:\n  - source: discovery\n    enabled: false\n');
    for (const [path, text] of Object.entries(extra)) put(path, text);
  };

  /** After the boot: the made-up secret the login names, the owner's confirm of the held login, and a wait until the runtime is startable. */
  const configureHarness = async (machine: Machine): Promise<void> => {
    const secret = `walk-${randomBytes(6).toString('hex')}`;
    SENSITIVE.push(secret);
    const stored = await api(machine, 'POST', '/v1/secrets', { name: 'WALK_STANDIN_TOKEN', value: secret });
    if (stored.status >= 300) throw new Error(`storing the stand-in secret answered ${stored.status}`);
    const confirmPending = async (): Promise<void> => {
      const status = await api(machine, 'GET', '/v1/config/status');
      const pending = (JSON.parse(status.text) as { pending?: { path: string; etag: string }[] }).pending ?? [];
      for (const held of pending) {
        const confirmed = await api(machine, 'POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
        log(`confirm held ${held.path}: ${confirmed.status}`);
      }
    };
    await confirmPending();
    // A runtime that can start needs a profile with at least one layer ("This profile has no layers yet" otherwise): the normal verbs,
    // the way a person does it (the same recipe as scripts/updtest/ut.ts, tree/23/update-test).
    const cur = await api(machine, 'GET', '/v1/config/file?path=instructions/walk-main.yaml');
    const etag = (() => {
      try {
        return (JSON.parse(cur.text) as { etag?: string }).etag ?? '';
      } catch {
        return '';
      }
    })();
    const wrote = await api(machine, 'PUT', '/v1/config/file', {
      path: 'instructions/walk-main.yaml',
      text: 'text: |\n  Morning-walk instructions. Be brief.\n',
      etag,
    });
    log(`instructions write: ${wrote.status}`);
    // The owner's machine has a model list (the catalog downloaded); a test server has no network. A model set gives the runtime the
    // same: a list with one model, so the New-ferret form can offer the runtime (no model list = "Start ferret" stays off).
    const msCur = await api(machine, 'GET', '/v1/config/file?path=model-sets/walk-models.yaml');
    const msEtag = (() => {
      try {
        return (JSON.parse(msCur.text) as { etag?: string }).etag ?? '';
      } catch {
        return '';
      }
    })();
    log(`model set read: ${msCur.status} ${msCur.text.slice(0, 120)}`);
    const ms = await api(machine, 'PUT', '/v1/config/file', {
      path: 'model-sets/walk-models.yaml',
      text: 'models:\n  - claude-sonnet-5-5\ndefault: claude-sonnet-5-5\n',
      etag: msEtag,
    });
    log(`model set write: ${ms.status} ${ms.text.slice(0, 120)}`);
    for (const args of [
      [
        'profile',
        'build',
        'walk-plain',
        '--layer',
        'instructions/walk-main',
        '--layer',
        'modelSets/walk-models',
        '--yes',
      ],
      ['runtime', 'add', 'claude-default', '--login', 'walk', '--profile', 'walk-plain', '--yes'],
    ]) {
      let done = await fy(machine, args);
      log(`fy ${args.slice(0, 2).join(' ')}: exit ${done.code} ${flat(done.out + done.err).slice(0, 260)}`);
      if (done.code !== 0 && args[0] === 'profile') {
        // the model set is only there so the New-ferret form can offer the runtime: the walk goes on without it
        done = await fy(machine, ['profile', 'build', 'walk-plain', '--layer', 'instructions/walk-main', '--yes']);
        log(`fy profile build (without the model set): exit ${done.code} ${flat(done.out + done.err).slice(0, 200)}`);
      }
    }
    await confirmPending();
    // the confirm starts a fleet apply: wait until the runtime is listed (never restart before then)
    const listed = await rig.waitFor(
      'the runtime claude-default to be listed',
      async () => {
        const r2 = await fy(machine, ['runtimes']);
        return r2.code === 0 && r2.out.includes('claude-default');
      },
      60_000,
      1000,
    );
    log(`runtime claude-default listed: ${listed}`);
    // a restart must never cut a fleet apply short (it leaves a stale lock and every launch is then refused)
    const lock = join(machine.home, 'fleet', '.fy-fleet-apply.lock');
    let quiet = 0;
    for (let i = 0; i < 120 && quiet < 4; i += 1) {
      quiet = existsSync(lock) ? 0 : quiet + 1;
      await sleep(500);
    }
    log(`fleet apply lock gone: ${!existsSync(lock)}`);
  };

  const rig: Rig = {
    build,
    app,
    out,
    pictures,
    work,
    sha,
    log,
    results,
    api,
    fy,

    async startMachine(name, opts) {
      const parent = join(work, name);
      const home = join(parent, 'h');
      mkdirSync(join(parent, 'user-home'), { recursive: true });
      // A pane does not carry FY_HOME. The preview build listens on the default port, which a pane's fy finds by itself; a normal-build
      // walk uses a free port, so its panes get a `fy` that names this machine's home (rig only: the panes of a real machine use the default home).
      const paneBin = join(parent, 'pane-bin');
      mkdirSync(paneBin, { recursive: true });
      writeFileSync(join(paneBin, 'fy'), `#!/bin/sh\nexport FY_HOME='${home}'\nexec '${runBin}/fy' "$@"\n`, {
        mode: 0o755,
      });
      const env: Record<string, string> = {
        // the stand-in `claude` first; then the ordinary tools (tmux, sh, bun)
        PATH: `${shimDir}:${build === 'preview' || process.argv.includes('--no-pane-bin') ? '' : `${paneBin}:`}${runBin}:${dirname(process.execPath)}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        HOME: join(parent, 'user-home'),
        FY_HOME: home,
        // the preview build boots only on port 7457 with its marker (docs/grants.md: Test builds ask no passkey)
        FY_PORT: build === 'preview' ? '7457' : '0',
        ...(build === 'preview' ? { FY_PREVIEW_INSTANCE: '1' } : {}),
        LANG: 'C.UTF-8',
        // the model list is downloaded as on the owner's machine (with it off the new-ferret form says "No model list for Claude Code yet" and cannot start)
        ...(process.env.MW_CATALOG_OFF === '1' ? { FY_MODEL_CATALOG: 'off' } : {}),
        FY_LOCAL_MODELS: 'off',
        FY_RELAY_DIRECTORY_ORIGIN: 'off',
        FY_UPDATE_CHECK: 'off',
        FYD_BACKGROUND_DELAY_SECONDS: '3600',
      };
      const machine: Machine = {
        name,
        parent,
        home,
        url: '',
        alias: '',
        token: '',
        daemonId: '',
        child: undefined as never,
        logFile: join(parent, 'daemon-stdio.log'),
        // outside /tmp: the daemon calls a temporary folder "not a project" and refuses to start a helper there
        project: join(projectsRoot, name, 'project'),
        env,
      };
      writeFileSync(machine.logFile, '');
      // A home must be made by a real boot (home.json): boot once, stop it cleanly (nothing is running yet), seed, boot again.
      await bootDaemon(machine);
      await sleep(4000);
      const first = machine.child;
      if (first.pid !== undefined) process.kill(first.pid, 'SIGTERM');
      for (let i = 0; i < 150 && first.exitCode === null; i += 1) await sleep(200);
      if (first.exitCode === null) throw new Error('the first boot did not stop on SIGTERM in 30 s');
      if (opts?.bare === true) {
        mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
        writeFileSync(join(home, 'config', 'connections.yaml'), 'relay:\n  - source: discovery\n    enabled: false\n', { mode: 0o600 });
        writeFileSync(join(home, 'config', 'plugins.yaml'), 'work: on\n', { mode: 0o600 });
      } else seedConfig(home, opts?.extraFiles ?? {});
      await bootDaemon(machine);
      const identity = JSON.parse((await api(machine, 'GET', '/v1/pair/identity')).text) as { daemonId: string };
      machine.daemonId = identity.daemonId;
      const named = await api(machine, 'PUT', '/v1/config/file', { path: 'host.yaml', text: `name: ${name}\n` });
      log(`naming ${name}: ${named.status}`);
      if (opts?.bare !== true) await configureHarness(machine);
      // plugins are read at boot: the confirmed plugins.yaml (work: on = Board and Agenda) counts after one clean restart
      await rig.restartMachine(machine);
      // a project: a git folder, added through the normal verb (the way a person does it)
      mkdirSync(machine.project, { recursive: true });
      writeFileSync(join(machine.project, 'README.md'), '# Walk project\n\nMade up for the morning walk.\n');
      for (const args of [
        ['init', '-q'],
        ['add', '.'],
        ['-c', 'user.name=Walk', '-c', 'user.email=walk@example.test', 'commit', '-q', '-m', 'first'],
      ])
        spawnSync('git', args, { cwd: machine.project, stdio: 'ignore' });
      const added = await fy(machine, ['project', 'add', machine.project, '--name', 'Walk Project']);
      log(`project add: exit ${added.code} ${flat(added.out + added.err).slice(0, 200)}`);
      front(machine);
      machines.push(machine);
      log(
        `machine ${name} up on ${machine.url} (pid ${machine.child.pid}), alias ${machine.alias}, id ${machine.daemonId.slice(0, 12)}…`,
      );
      return machine;
    },

    async restartMachine(machine, opts) {
      const old = machine.child;
      const t0 = Date.now();
      if (opts?.swapBinary === true) {
        // --swap-bin <dir>: a DIFFERENT build (its compiled files, as compile.sh names them) replaces the installed set; else the same build is copied
        const newDir = process.argv.includes('--swap-bin')
          ? process.argv[process.argv.indexOf('--swap-bin') + 1]
          : undefined;
        if (newDir !== undefined) {
          for (const name of ['fy', 'fyd-browser-worker', 'fyw']) {
            const src = join(newDir, `${name}-${suffix}`);
            if (existsSync(src)) {
              copyFileSync(src, join(runBin, `${name}.new`));
              chmodSync(join(runBin, `${name}.new`), 0o755);
              renameSync(join(runBin, `${name}.new`), join(runBin, name));
            }
          }
          copyFileSync(join(newDir, `fyd-${suffix}`), `${fydBin}.new`);
          log(`new build taken from ${newDir}`);
        } else copyFileSync(fydBin, `${fydBin}.new`);
        chmodSync(`${fydBin}.new`, 0o755);
        try {
          unlinkSync(`${fydBin}.previous`);
        } catch {
          /* none yet */
        }
        linkSync(fydBin, `${fydBin}.previous`);
        renameSync(`${fydBin}.new`, fydBin);
        log(`binary swapped (new -> live, live kept as .previous)`);
      }
      if (old.pid !== undefined && old.exitCode === null) {
        process.kill(old.pid, opts?.mode === 'kill' ? 'SIGKILL' : 'SIGTERM');
        for (let i = 0; i < 100 && old.exitCode === null && old.signalCode === null; i += 1) await sleep(200);
        if (old.exitCode === null && old.signalCode === null) process.kill(old.pid, 'SIGKILL');
      }
      const down = Date.now();
      await opts?.whileDown?.();
      await bootDaemon(machine);
      log(
        `machine ${machine.name} restarted (${opts?.mode ?? 'term'}${opts?.swapBinary ? ', binary swapped' : ''}) on ${machine.url} (pid ${machine.child.pid}); stop took ${down - t0} ms, boot to ready ${Date.now() - down} ms`,
      );
    },

    fyCommand(machine) {
      const file = join(work, `fy-for-${machine.name}`);
      writeFileSync(
        file,
        `#!/bin/sh\nexport FY_HOME='${machine.home}' HOME='${join(machine.parent, 'user-home')}' NO_COLOR=1 FY_UPDATE_CHECK=off\nexec '${fyBin}' "$@"\n`,
      );
      chmodSync(file, 0o755);
      return file;
    },

    async pairInto(phone, machine) {
      await pairAndUnlock(phone, machine);
    },

    async openApp(machine, view) {
      const v = VIEWS[view];
      const tag = `${machine.name}-${v.w}`;
      const context = await browser.newContext({
        viewport: { width: v.w, height: v.h },
        deviceScaleFactor: 1,
        isMobile: v.phone,
        hasTouch: v.phone,
        colorScheme:
          (process.argv.includes('--scheme')
            ? process.argv[process.argv.indexOf('--scheme') + 1]
            : process.env.MW_SCHEME) === 'dark'
            ? 'dark'
            : 'light',
        reducedMotion: 'no-preference',
        // the owner's zone (Los Angeles) so "in the person's own zone" can be read; override with --tz <IANA name>
        timezoneId: process.argv.includes('--tz')
          ? process.argv[process.argv.indexOf('--tz') + 1]
          : 'America/Los_Angeles',
        ignoreHTTPSErrors: true,
        serviceWorkers: 'allow',
      });
      const page = await context.newPage();
      const problems: string[] = [];
      const all: string[] = [];
      const note = (text: string): void => {
        const t = scrub(text);
        problems.push(t);
        all.push(t);
        log(`[${tag}] ${t}`);
      };
      page.on('requestfailed', r =>
        note(
          `requestfailed ${r
            .url()
            .replace(/code=[^&;]*/u, 'code=…')
            .slice(0, 140)} ${r.failure()?.errorText ?? ''}`,
        ),
      );
      page.on('response', r => {
        if (r.status() >= 400)
          note(
            `http ${r.status()} ${r
              .url()
              .replace(/code=[^&;]*/u, 'code=…')
              .slice(0, 140)}`,
          );
      });
      page.on('pageerror', e => note(`pageerror: ${String(e).slice(0, 220)}`));
      page.on('console', m => {
        if (m.type() === 'error') note(`console.error: ${m.text().slice(0, 220)}`);
      });
      const cdp = await context.newCDPSession(page);
      await cdp.send('WebAuthn.enable', { enableUI: false });
      const added = (await cdp.send('WebAuthn.addVirtualAuthenticator', {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      })) as { authenticatorId: string };
      const phone: Phone = {
        tag,
        view,
        context,
        page,
        cdp,
        authenticatorId: added.authenticatorId,
        problems,
        allProblems: all,
      };
      phones.push(phone);
      await pairAndUnlock(phone, machine);
      return phone;
    },

    async shot(phone, name) {
      shotNo += 1;
      const file = join(pictures, `${String(shotNo).padStart(3, '0')}-${phone.tag}-${name}.jpg`);
      await phone.page
        .screenshot({ path: file, type: 'jpeg', quality: 72 })
        .catch(error => log(`shot ${name} failed: ${String(error).slice(0, 120)}`));
      log(`picture ${file}`);
      return file;
    },

    takeProblems(phone) {
      const taken = phone.problems.slice();
      phone.problems.length = 0;
      return taken;
    },

    async startFerret(machine, o) {
      const args = [
        'new',
        '--runtime',
        (o as { runtime?: string }).runtime ?? 'claude-default',
        '--cwd',
        machine.project,
        '--name',
        o.name,
        o.brief,
      ];
      const r = await fy(machine, args, o.sessionToken === undefined ? undefined : { sessionToken: o.sessionToken });
      log(`fy new "${o.name}": exit ${r.code} ${flat(r.out).slice(0, 160)} ${flat(r.err).slice(0, 160)}`);
      if (r.code !== 0) throw new Error(`fy new failed: ${flat(r.out + r.err).slice(0, 300)}`);
      const found = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err);
      if (found?.[1] === undefined) throw new Error(`fy new printed no ferret id: ${flat(r.out).slice(0, 200)}`);
      return found[1];
    },

    async sayAs(machine, ferretId, text, from) {
      void from;
      return await fy(machine, ['send', ferretId, text]);
    },

    async ferrets(machine) {
      const r = await api(machine, 'GET', '/v1/ferrets');
      if (r.status !== 200) return [];
      const body = JSON.parse(r.text) as
        | { ferrets?: { id: string; name?: string; state?: string; parent?: string | null }[] }
        | { id: string }[];
      return Array.isArray(body) ? (body as never) : (body.ferrets ?? []);
    },

    async waitFor(what, test, ms = 60_000, every = 500) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await Promise.resolve(test()).catch(() => false)) return true;
        await sleep(every);
      }
      log(`waited ${Math.round(ms / 1000)} s for ${what}: not seen`);
      return false;
    },

    async step(id, name, body) {
      const result: StepResult = {
        id,
        name,
        verdict: 'NOT SEEN',
        notes: [],
        pictures: [],
        started: Date.now(),
        seconds: 0,
      };
      let broken = false;
      let seenAny = false;
      let missed = false;
      const api2: StepApi = {
        seen: note => {
          seenAny = true;
          result.notes.push(`seen: ${note}`);
        },
        broken: note => {
          broken = true;
          result.notes.push(`BROKEN: ${note}`);
        },
        notSeen: note => {
          missed = true;
          result.notes.push(note.startsWith('NOT LOOKED AT') ? note : `not seen: ${note}`);
        },
        picture: file => result.pictures.push(file.split('/').pop() ?? file),
        check: (ok, note) => {
          if (ok) api2.seen(note);
          else api2.broken(note);
          return ok;
        },
      };
      log(`STEP ${id} ${name}: start`);
      try {
        await body(api2);
      } catch (error) {
        broken = true;
        result.notes.push(`BROKEN: step threw: ${scrub(String(error)).slice(0, 400)}`);
        log(`STEP ${id} threw: ${scrub(String((error as Error)?.stack ?? error)).slice(0, 800)}`);
        // a picture of every phone at the moment of failure
        for (const p of phones) result.pictures.push((await rig.shot(p, `${id}-failure`)).split('/').pop() ?? '');
      }
      result.verdict = broken ? 'BROKEN' : seenAny && !missed ? 'SEEN' : 'NOT SEEN';
      result.seconds = Math.round((Date.now() - result.started) / 1000);
      results.push(result);
      log(`STEP ${id} ${name}: ${result.verdict} (${result.seconds} s)`);
      writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
      return result;
    },

    report() {
      const lines = ['| Step | Name | Verdict | Pictures | Notes |', '|---|---|---|---|---|'];
      for (const r of results)
        lines.push(
          `| ${r.id} | ${r.name} | **${r.verdict}** | ${r.pictures.join(', ')} | ${r.notes.map(n => n.replaceAll('|', '/')).join('<br>')} |`,
        );
      const text = lines.join('\n');
      writeFileSync(join(out, 'RESULT-table.md'), `${text}\n`);
      return text;
    },

    async stop() {
      for (const p of phones) await p.context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
      for (const f of fronts) await f.stop(true);
      for (const m of machines) {
        const c = m.child;
        if (c?.pid !== undefined && c.exitCode === null) {
          try {
            process.kill(c.pid, 'SIGTERM');
          } catch {
            /* gone */
          }
        }
      }
      await sleep(3000);
      for (const m of machines) {
        const c = m.child;
        if (c?.pid !== undefined && c.exitCode === null) {
          try {
            process.kill(c.pid, 'SIGKILL');
          } catch {
            /* gone */
          }
        }
        // the daemon's own private tmux server (its own socket under the home), by that socket only
        const tmux = Bun.which('tmux');
        if (tmux !== null)
          spawnSync(tmux, ['-S', join(m.home, 'state', 'terminals', 'tmux.sock'), 'kill-server'], { stdio: 'ignore' });
      }
      rmSync(projectsRoot, { recursive: true, force: true }); // the folder this run made, by its own literal path
      await tls.stop(true);
      await plain.stop();
      log('rig stopped');
    },
  };

  // ── the browser steps shared by every walk: pair, then unlock ───────────────────────────────────────────────────────────
  const mint = async (machine: Machine): Promise<string> => {
    const minted = await api(machine, 'POST', '/v1/pair/code', {});
    if (minted.status !== 200 && minted.status !== 201)
      throw new Error(`minting a pairing code answered ${minted.status}`);
    const body = JSON.parse(minted.text) as { code: string; pairUrl?: string; refusal?: string };
    if (body.pairUrl === undefined) throw new Error(`no link: ${body.refusal ?? 'no reason'}`);
    SENSITIVE.push(body.code);
    const fragment = new URL(body.pairUrl).hash.slice(1);
    const fp =
      new Map(
        fragment
          .split(';')
          .slice(1)
          .map(part => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]),
      ).get('fp') ?? '';
    return `v1;url=${encodeURIComponent(machine.alias)};code=${body.code};fp=${fp}`;
  };

  const pairAndUnlock = async (p: Phone, machine: Machine): Promise<void> => {
    const fragment = await mint(machine);
    await p.page.goto(`${app}/pair`, { waitUntil: 'domcontentloaded' });
    await p.page.evaluate(f => {
      window.location.hash = f;
    }, fragment);
    await p.page.getByText('Connect this device?').waitFor({ timeout: 60_000 });
    await sleep(1000);
    await rig.shot(p, 'pair-1-connect');
    await p.page.locator('[data-step-next]').click({ timeout: 30_000 });
    await sleep(4000);
    await sleep(1500);
    const confirmButton = p.page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true });
    if (await confirmButton.isVisible().catch(() => false)) await confirmButton.click();
    const add = p.page.locator('[data-first-passkey-add]');
    if (build === 'preview') {
      // a test build asks no passkey: the device is paired and counts as unlocked
      await p.page
        .locator('[data-paired-toast]')
        .waitFor({ timeout: 60_000 })
        .catch(() => log(`[${p.tag}] no paired toast (continuing)`));
      log(`[${p.tag}] paired with ${machine.name} (preview build: no passkey asked)`);
      await rig.shot(p, 'pair-2-paired');
      const later = p.page.getByRole('button', { name: 'Not now', exact: true });
      if (await later.isVisible().catch(() => false)) await later.click({ timeout: 3000 }).catch(() => undefined);
      return;
    }
    await add.waitFor({ timeout: 45_000 }).catch(async error => {
      await rig.shot(p, 'pair-stuck');
      log(
        `[${p.tag}] pairing stuck; page says: ${flat(
          await p.page
            .locator('body')
            .innerText()
            .catch(() => ''),
        ).slice(0, 600)}`,
      );
      throw error;
    });
    await rig.shot(p, 'pair-2-passkey');
    await add.click();
    const unlock = p.page.locator('[data-passkey-unlock]');
    await unlock.waitFor({ timeout: 60_000 }).catch(async error => {
      await rig.shot(p, 'pair-3-stuck');
      log(`[${p.tag}] after Add a passkey now, no unlock button; page says: ${flat(await p.page.locator('body').innerText().catch(() => '')).slice(0, 800)}`);
      throw error;
    });
    await rig.shot(p, 'pair-3-unlock');
    await unlock.click();
    await sleep(3000);
    await p.page
      .locator('[data-passkey-unlocked]')
      .waitFor({ timeout: 20_000 })
      .catch(() => log(`[${p.tag}] no unlocked marker (continuing)`));
    log(`[${p.tag}] paired with ${machine.name}, passkey added, unlocked`);
    const next = p.page.locator('[data-step-next]');
    if (await next.isVisible().catch(() => false)) await next.click().catch(() => undefined);
    await p.page
      .locator('[data-paired-toast]')
      .waitFor({ timeout: 60_000 })
      .catch(() => log(`[${p.tag}] no paired toast (continuing)`));
    const notNow = p.page.getByRole('button', { name: 'Not now', exact: true });
    if (await notNow.isVisible().catch(() => false)) await notNow.click({ timeout: 3000 }).catch(() => undefined);
  };

  return rig;
}

/**
 * ONE small set of contact sheets per run, made here on the server (JPEG, long side 1600, every tile named by its step and width), so a pull
 * carries a few files instead of every picture (PULL-RULE.md). 390 views: 4 x 2 per sheet; 1280 views: 2 x 2 per sheet.
 */
async function makeSheets(rig: Rig): Promise<void> {
  const files = readdirSync(rig.pictures)
    .filter(f => f.endsWith('.jpg') && !f.startsWith('sheet-'))
    .sort();
  const phone = files.filter(f => /-390-/u.test(f));
  const desk = files.filter(f => /-1280-/u.test(f));
  const executablePath =
    Bun.which('google-chrome') ?? Bun.which('chromium') ?? Bun.which('chromium-browser') ?? undefined;
  if (executablePath === undefined) return;
  const browser = await chromium
    .launch({ executablePath, headless: true, args: ['--no-sandbox', '--host-resolver-rules=MAP *.workers.dev 127.0.0.1, MAP *.trycloudflare.com 127.0.0.1'] })
    .catch(() => undefined);
  if (browser === undefined) return;
  const page = await browser.newPage({ viewport: { width: 1600, height: 1600 } });
  let n = 0;
  const sheet = async (list: string[], cols: number, rows: number, tileW: number, tag: string): Promise<void> => {
    for (let i = 0; i < list.length; i += cols * rows) {
      const group = list.slice(i, i + cols * rows);
      const tiles = group
        .map(
          f =>
            `<figure style="margin:0;width:${tileW}px"><img src="file://${join(rig.pictures, f)}" style="width:${tileW}px;display:block"><figcaption style="font:12px monospace;color:#000">${f.replace(/^\d+-Walk-/u, '').replace('.jpg', '')}</figcaption></figure>`,
        )
        .join('');
      const html = join(rig.pictures, 'sheet.html');
      writeFileSync(
        html,
        `<body style="margin:0;background:#fff"><div style="display:flex;flex-wrap:wrap;gap:6px;padding:4px;width:1590px">${tiles}</div></body>`,
      );
      await page.goto(`file://${html}`);
      await page.waitForTimeout(400);
      const out = join(rig.pictures, `sheet-${tag}-${String(++n).padStart(2, '0')}.jpg`);
      await page.screenshot({ path: out, type: 'jpeg', quality: 72, fullPage: true, clip: undefined });
    }
  };
  await sheet(phone, 4, 2, 388, '390');
  await sheet(desk, 2, 2, 780, '1280');
  await browser.close();
}

/** Runs `main` and ends everything by its own PIDs whatever happens; exit code 1 when any step is BROKEN. */
export async function runWalk(options: RigOptions, main: (rig: Rig) => Promise<void>): Promise<void> {
  let rig: Rig | undefined;
  try {
    rig = await startRig(options);
    await main(rig);
  } catch (error) {
    console.error(`WALK FAILED: ${scrub(String((error as Error)?.stack ?? error)).slice(0, 2500)}`);
    process.exitCode = 1;
  } finally {
    if (rig !== undefined) {
      await makeSheets(rig).catch(e => console.log(`contact sheets: ${String(e).slice(0, 160)}`));
      console.log(rig.report());
      // one short line per note: the server's log tail cuts a long line, and the table row is one long line
      for (const s of rig.results) {
        console.log(`RESULT ${s.id} ${s.verdict} (${s.seconds} s) ${s.name.slice(0, 80)}`);
        for (const n of s.notes) console.log(`  ${n.slice(0, 330)}`);
        if (s.pictures.length) console.log(`  pictures: ${s.pictures.join(' ')}`);
      }
      if (rig.results.length === 0) {
        console.log('NO STEP RAN: an empty result is "not run", never a pass.');
        process.exitCode = 1;
      }
      if (rig.results.some(r => r.verdict === 'BROKEN')) process.exitCode = 1;
      await rig.stop();
    }
    process.exit(process.exitCode ?? 0);
  }
}

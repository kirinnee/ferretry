#!/usr/bin/env bun
/**
 * `fy-try`: one real Ferretry 5.0 test instance per pull request, on this box (design: the try-links DESIGN.md §3–§7).
 *
 *   fy-try up <pr> [--no-app]   build the PR's merge commit, start its instance, seed it, prove the logins are personal
 *   fy-try pair <pr>            the loop the owner meets in a terminal: a fresh pairing link until one is redeemed
 *   fy-try status               one line per slot
 *   fy-try down <pr>            stop the instance and remove everything of it
 *
 * THE RULES THIS FILE KEEPS (each one is a measured failure of something simpler):
 *   - Every `fy` call at an instance goes through `fyCall`: a CLEAN environment (HOME, LANG, PATH, FY_HOME, FY_URL) and
 *     nothing of the caller's. A ferret's own `FY_SESSION_TOKEN` would turn the admin call into a ferret's; its `FY_HOME`
 *     is v4's home; `FY_URL` stops `fy` from starting a stray daemon outside the unit's cap.
 *   - PR code never runs in the caller's shell: the compile is a transient unit in `fy_try.slice` with a clean environment.
 *   - Units are stopped by their exact name. No pattern, no pkill.
 *   - Nothing here prints a pairing code (it goes to the terminal through `fy pair` itself) or an account address.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  ACCOUNT_PROBLEM_SENTENCE,
  APP_RUN_APPEAR_MS,
  APP_WORKFLOW,
  type AccountFacts,
  BASE_BRANCH,
  MAX_SLOTS,
  type ListedRun,
  REPO,
  PAIR_LOOP_LIMIT_MS,
  SLICE,
  SLICE_PROPERTIES,
  type SlotPaths,
  type SlotRecord,
  CLEAR_SCREEN,
  accountProblem,
  appLink,
  appOrigin,
  buildTree,
  buildUnitName,
  buildUnitArgs,
  chooseSlot,
  claudeAccount,
  codexAccount,
  configStates,
  daemonServes,
  daemonUnitArgs,
  descendantsRss,
  dropSlot,
  environmentNames,
  formatKiB,
  findAppRun,
  fullSentence,
  gateYaml,
  helperEnv,
  hostCredentialHome,
  limitsYaml,
  linkExecuted,
  loginIsPlainHost,
  pairFallbackLine,
  pairHeader,
  pairedSentence,
  parseAllowedAccounts,
  parsePr,
  parsePull,
  parseSlotFlag,
  parseRuntimes,
  parseSlots,
  rebuildVerdict,
  refusePull,
  relayDiscovered,
  reportedHome,
  serializeSlots,
  short,
  slotBin,
  slotBinNew,
  slotBinOld,
  slotHome,
  slotPort,
  slotRoot,
  slotSample,
  sliceUnitText,
  unitEnvProblem,
  unitName,
  upsertSlot,
  workflowUrl,
} from './lib.ts';

// ─── the machine ─────────────────────────────────────────────────────────────────────────────────────────────────

// No environment variable steers any of these: the root is where `rm -rf` and the allowlist live, the repository is whose
// code is built, and the home is what every unit runs as.
const USER_HOME = homedir();
const ROOT = join(USER_HOME, '.fy-try');
const SLICE_FILE = join(USER_HOME, '.config', 'systemd', 'user', SLICE);
const SLOTS_FILE = join(ROOT, 'slots.json');
const WORKFLOW = APP_WORKFLOW;
const READY_TIMEOUT_MS = 90_000;
const APP_TIMEOUT_MS = 25 * 60_000;

/** What a failure undoes before it exits (a slot reserved for a build that never finished). */
const exitHooks: (() => void)[] = [];

const fail = (message: string): never => {
  console.error(`❌ ${message}`);
  for (const hook of exitHooks.splice(0)) hook();
  process.exit(1);
};
const step = (message: string): void => console.log(`▸ ${message}`);

interface Ran {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  /** The signal that ended the child (a Ctrl-C reaches it with us), when one did. */
  readonly signal?: string;
}

/** `gh` prints an account banner on stderr before anything it has to say; the sentence is what follows it. */
const withoutBanner = (text: string): string =>
  text
    .split('\n')
    .filter(line => !line.startsWith('🔐'))
    .join('\n');

/** A host-side tool (gh, git, systemctl) with this process's own environment. Never used for `fy`. */
function host(cmd: readonly string[], options: { cwd?: string; input?: string } = {}): Ran {
  const [file, ...args] = cmd;
  const run = spawnSync(file ?? '', args, {
    cwd: options.cwd,
    input: options.input,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  return {
    code: run.status ?? 1,
    out: run.stdout ?? '',
    err: withoutBanner(run.stderr ?? run.error?.message ?? '').trim(),
  };
}

const pathsOf = (slot: number): SlotPaths => ({ userHome: USER_HOME, root: ROOT, slot });

/**
 * THE ONE HELPER. `env` replaces the whole environment (what `env -i` does), so nothing of ours reaches `fy`.
 * `inherit` hands the terminal to the call (a pairing screen), and then nothing is captured.
 */
function fyCall(slot: number, args: readonly string[], options: { input?: string; inherit?: boolean } = {}): Ran {
  const paths = pathsOf(slot);
  const run = spawnSync(`${slotBin(ROOT, slot)}/fy`, [...args], {
    env: { ...helperEnv(paths) },
    input: options.input,
    encoding: 'utf8',
    stdio: options.inherit === true ? 'inherit' : ['pipe', 'pipe', 'pipe'],
    maxBuffer: 1 << 28,
  });
  return {
    code: run.status ?? 1,
    out: run.stdout ?? '',
    err: run.stderr ?? run.error?.message ?? '',
    ...(run.signal === null ? {} : { signal: run.signal }),
  };
}

const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const unitActive = (slot: number): boolean =>
  host(['systemctl', '--user', 'is-active', unitName(slot)]).out.trim() === 'active';

/**
 * Before every write at an instance: its unit is running, and the daemon that answers on its port says its home is the
 * slot's. Anything else (a stray daemon, another instance on the port) stops the write.
 */
function assertInstance(slot: number): void {
  if (!unitActive(slot)) fail(`${unitName(slot)} is not running; refusing to write to slot ${slot}`);
  const status = fyCall(slot, ['config', 'status', '--json']);
  const home = reportedHome(json(status.out));
  if (home !== slotHome(ROOT, slot)) {
    fail(
      `the daemon on port ${slotPort(slot)} does not report slot ${slot}'s home; refusing to write (${status.err.trim() || 'no answer'})`,
    );
  }
}

// ─── state ───────────────────────────────────────────────────────────────────────────────────────────────────────

const readSlots = (): readonly SlotRecord[] =>
  parseSlots(existsSync(SLOTS_FILE) ? readFileSync(SLOTS_FILE, 'utf8') : undefined);

function writeSlots(records: readonly SlotRecord[]): void {
  mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  const temp = `${SLOTS_FILE}.${process.pid}`;
  writeFileSync(temp, serializeSlots(records), { mode: 0o600 });
  renameSync(temp, SLOTS_FILE);
}

/** One `fy-try` changes the slot table at a time: a directory is the lock (its creation is atomic). */
async function withLock<T>(action: () => T): Promise<T> {
  const lock = join(ROOT, '.lock');
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 120_000) rmSync(lock, { recursive: true, force: true });
      } catch {
        // the holder just released it
      }
      if (Date.now() > deadline) fail('another fy-try holds the slot table; try again in a moment');
      await Bun.sleep(200);
    }
  }
  try {
    return action();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

// ─── the pull request ────────────────────────────────────────────────────────────────────────────────────────────

function readPull(pr: number) {
  const run = host(['gh', 'api', `repos/${REPO}/pulls/${pr}`]);
  if (run.code !== 0) return fail(`cannot read PR ${pr} from GitHub: ${run.err.trim().split('\n')[0] ?? 'no answer'}`);
  const pull = parsePull(json(run.out));
  if (pull === undefined) return fail(`GitHub's answer for PR ${pr} is not a pull request`);
  return pull;
}

// ─── the logins proof ────────────────────────────────────────────────────────────────────────────────────────────

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The host's two accounts, checked against the allowlist and the liftoff rules. Names only; no address is ever printed. */
function hostAccountProblems(): readonly string[] {
  const allowedPath = join(ROOT, 'allowed-accounts');
  if (!existsSync(allowedPath)) return [`${allowedPath} does not exist`];
  const allowed = parseAllowedAccounts(readFileSync(allowedPath, 'utf8'));
  const checks: readonly [string, AccountFacts][] = [
    ['claude', claudeAccount(readJsonFile(join(USER_HOME, '.claude.json')))],
    ['codex', codexAccount(readJsonFile(join(USER_HOME, '.codex', 'auth.json')))],
  ];
  const problems: string[] = [];
  for (const [name, facts] of checks) {
    const problem = accountProblem(facts, allowed);
    if (problem !== undefined) problems.push(`${name}: ${ACCOUNT_PROBLEM_SENTENCE[problem]}`);
  }
  return problems;
}

function failProof(slot: number | undefined, problems: readonly string[], unlink: boolean): never {
  loginProofFailed = true;
  if (slot !== undefined && unlink) {
    for (const harness of ['claude-code', 'codex']) unlinkHarness(slot, harness);
    stopUnit(slot);
  }
  return fail(
    `personal-login check failed${unlink ? ' (runtimes unlinked, instance stopped)' : ''}:\n  - ${problems.join('\n  - ')}`,
  );
}

function listRuntimes(slot: number) {
  return parseRuntimes(json(fyCall(slot, ['runtime', 'ls', '--json']).out));
}

function unlinkHarness(slot: number, harness: string): void {
  for (const runtime of listRuntimes(slot).filter(item => item.harness === harness)) {
    fyCall(slot, ['runtime', 'rm', runtime.name, '--yes']);
  }
}

/** The daemon process's own environment, from /proc: the truth, not what the unit file declared. */
function daemonEnvironmentNames(slot: number): readonly string[] {
  const pid = host(['systemctl', '--user', 'show', unitName(slot), '-p', 'MainPID', '--value']).out.trim();
  if (!/^[1-9]\d*$/u.test(pid)) return [];
  try {
    return readFileSync(`/proc/${pid}/environ`, 'utf8')
      .split('\0')
      .map(pair => pair.split('=')[0] ?? '')
      .filter(name => name !== '');
  } catch {
    return [];
  }
}

/** After linking: each runtime is a plain host login, and the daemon that read the homes could not have been pointed elsewhere. */
function proveLinked(slot: number): readonly string[] {
  const problems: string[] = [];
  const declared = unitEnvProblem(
    environmentNames(host(['systemctl', '--user', 'show', unitName(slot), '-p', 'Environment']).out),
  );
  if (declared !== undefined) problems.push(declared);
  const live = daemonEnvironmentNames(slot).filter(name =>
    /^(CLAUDE_|CODEX_|FY_SESSION|FY_TOKEN|FY_CREDENTIAL)/u.test(name),
  );
  if (live.length > 0) problems.push(`the running daemon's environment holds ${live.join(', ')}`);
  const runtimes = listRuntimes(slot);
  for (const harness of ['claude-code', 'codex']) {
    const runtime = runtimes.find(item => item.harness === harness);
    if (runtime === undefined) {
      problems.push(`${harness}: no runtime was linked`);
      continue;
    }
    const expected = hostCredentialHome(harness, USER_HOME);
    const file = join(slotHome(ROOT, slot), 'config', 'logins', `${runtime.loginId}.yaml`);
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    if (runtime.store !== 'host' || !loginIsPlainHost(text) || expected === undefined) {
      problems.push(`${harness}: the login is not the plain host sign-in (store ${runtime.store})`);
    }
  }
  return problems;
}

// ─── the slice and the units ─────────────────────────────────────────────────────────────────────────────────────

function ensureSlice(): void {
  const wanted = sliceUnitText();
  const current = existsSync(SLICE_FILE) ? readFileSync(SLICE_FILE, 'utf8') : '';
  if (current === wanted) return;
  mkdirSync(dirname(SLICE_FILE), { recursive: true });
  writeFileSync(SLICE_FILE, wanted);
  const reload = host(['systemctl', '--user', 'daemon-reload']);
  if (reload.code !== 0) fail(`systemctl --user daemon-reload failed: ${reload.err.trim()}`);
}

/** The slice's caps, read from the kernel's own files. */
function sliceProof(): readonly string[] {
  const group = host(['systemctl', '--user', 'show', SLICE, '-p', 'ControlGroup', '--value']).out.trim();
  const dir = `/sys/fs/cgroup${group}`;
  if (group === '' || !existsSync(dir)) return [`${SLICE}: no cgroup yet`];
  const read = (name: string): string => {
    try {
      return readFileSync(join(dir, name), 'utf8').trim();
    } catch {
      return 'not available (controller not delegated to the user manager)';
    }
  };
  return [
    `${SLICE} cpu.weight=${read('cpu.weight')} (asked ${SLICE_PROPERTIES.CPUWeight})`,
    `${SLICE} memory.max=${read('memory.max')} (asked ${SLICE_PROPERTIES.MemoryMax})`,
    `${SLICE} io.weight=${read('io.weight')} (asked ${SLICE_PROPERTIES.IOWeight})`,
  ];
}

/** Every running ferret of this instance, stopped by id, so a rebuild or a down leaves no agent behind. */
function stopFerrets(slot: number): void {
  if (!unitActive(slot)) return;
  const listed = json(fyCall(slot, ['ps', '--json']).out);
  const rows = Array.isArray(listed) ? listed : ((listed as { ferrets?: unknown } | undefined)?.ferrets ?? []);
  for (const row of rows as { id?: unknown }[]) {
    if (typeof row.id === 'string' && /^[\w-]+$/u.test(row.id)) fyCall(slot, ['stop', row.id]);
  }
}

/** Stop one instance by its exact unit name, and clear a failed state so the name can be used again. */
function stopUnit(slot: number): void {
  if (unitActive(slot)) host(['systemctl', '--user', 'stop', unitName(slot)]);
  host(['systemctl', '--user', 'reset-failed', unitName(slot)]);
}

async function waitReady(slot: number): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!unitActive(slot)) {
      const log = host(['journalctl', '--user', '-u', unitName(slot), '--no-pager', '-n', '8']).out;
      fail(`${unitName(slot)} stopped while starting:\n${log}`);
    }
    if (daemonServes(json(fyCall(slot, ['daemon', 'status', '--json']).out))) return;
    await Bun.sleep(1000);
  }
  return fail(`${unitName(slot)} was not serving after ${READY_TIMEOUT_MS / 1000} s`);
}

// ─── the app workflow ────────────────────────────────────────────────────────────────────────────────────────────

interface AppRun {
  readonly id: number;
  readonly url: string;
}

/** Start the app build and wait for its `deploy` job. Resolves with the run; rejects with a sentence. */
async function buildApp(pr: number): Promise<AppRun> {
  const started = Date.now() - 15_000;
  const dispatch = host(['gh', 'workflow', 'run', WORKFLOW, '--repo', REPO, '--ref', BASE_BRANCH, '-f', `pr=${pr}`]);
  if (dispatch.code !== 0) throw new Error(`could not start ${WORKFLOW}: ${dispatch.err.trim()}`);
  let run: ListedRun | undefined;
  const appearBy = Date.now() + APP_RUN_APPEAR_MS;
  while (run === undefined && Date.now() < appearBy) {
    await Bun.sleep(4000);
    const listed = json(
      host([
        'gh',
        'run',
        'list',
        '--repo',
        REPO,
        '--workflow',
        WORKFLOW,
        '--event',
        'workflow_dispatch',
        '--branch',
        BASE_BRANCH,
        '--limit',
        '10',
        '--json',
        'databaseId,createdAt,displayTitle,url',
      ]).out,
    ) as ListedRun[] | undefined;
    // Only a run titled exactly `try PR <n>` is ours: several leads may dispatch at once, and a guess would wait on theirs.
    run = findAppRun(Array.isArray(listed) ? listed : [], pr, started);
  }
  if (run === undefined) {
    throw new Error(
      `${WORKFLOW} was dispatched but no run titled "try PR ${pr}" appeared within ${APP_RUN_APPEAR_MS / 1000} s; look at ${workflowUrl()}`,
    );
  }
  const url = run.url;
  const deadline = Date.now() + APP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await Bun.sleep(10_000);
    const view = json(
      host(['gh', 'run', 'view', String(run.databaseId), '--repo', REPO, '--json', 'status,conclusion,jobs']).out,
    ) as { status: string; conclusion: string; jobs: { name: string; conclusion: string }[] } | undefined;
    if (view === undefined || view.status !== 'completed') continue;
    const deploy = view.jobs.find(job => /^deploy\b/iu.test(job.name));
    if (deploy?.conclusion === 'success') return { id: run.databaseId, url };
    throw new Error(
      `the app's deploy job ${deploy === undefined ? 'did not run' : `ended ${deploy.conclusion}`}: ${url}`,
    );
  }
  throw new Error(`the app run did not finish in ${APP_TIMEOUT_MS / 60_000} min: ${url}`);
}

// ─── the daemon build ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The directories of the pinned toolchain (bun, jq, git, awk, sed), asked of THIS checkout's own dev shell: the repository pins its
 * bun, and a different one refuses the frozen lockfile. Only nix store paths are taken; with no dev shell, the bun running this.
 */
function toolchainDirs(repoDir: string): readonly string[] {
  const asked = host([
    'direnv',
    'exec',
    repoDir,
    'sh',
    '-c',
    'for t in bun jq git awk sed; do dirname "$(command -v $t)"; done',
  ]);
  const dirs = asked.out.split('\n').filter(dir => dir.startsWith('/nix/store/'));
  return [...new Set(dirs.length > 0 ? dirs : [dirname(process.execPath)])];
}

/** Fetch the PR's merge ref, build it in a capped unit, copy the three binaries into the slot, and delete the build tree. */
async function buildDaemon(pr: number, slot: number, mergeCommit: string, repoDir: string): Promise<string> {
  const paths = pathsOf(slot);
  const fetch = host(['git', 'fetch', '--quiet', 'origin', `refs/pull/${pr}/merge`], { cwd: repoDir });
  if (fetch.code !== 0) fail(`git fetch of PR ${pr}'s merge ref failed: ${fetch.err.trim()}`);
  const fetched = host(['git', 'rev-parse', 'FETCH_HEAD'], { cwd: repoDir }).out.trim();
  if (fetched !== mergeCommit) {
    fail(
      `PR ${pr}'s merge ref is ${short(fetched)} but GitHub says ${short(mergeCommit)}: the PR just moved; run again`,
    );
  }
  const tree = buildTree(ROOT, pr);
  removeTree(repoDir, tree);
  mkdirSync(dirname(tree), { recursive: true });
  const added = host(['git', 'worktree', 'add', '--quiet', '--detach', tree, mergeCommit], { cwd: repoDir });
  if (added.code !== 0) fail(`git worktree add failed: ${added.err.trim()}`);
  exitHooks.push(() => removeTree(repoDir, tree));
  const log = join(ROOT, 'build', `pr-${pr}.log`);
  try {
    step(`building PR ${pr} (${short(mergeCommit)}) in ${paths.root}/build, capped unit fy-try-build-${slot}`);
    const code = await new Promise<number>(resolve => {
      const child = spawn('systemd-run', [...buildUnitArgs(paths, pr, tree, toolchainDirs(repoDir))], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      writeFileSync(log, '');
      child.stdout.on('data', chunk => appendFileSync(log, chunk));
      child.stderr.on('data', chunk => appendFileSync(log, chunk));
      child.on('close', exit => resolve(exit ?? 1));
    });
    if (code !== 0) {
      const tail = readFileSync(log, 'utf8').trim().split('\n').slice(-15).join('\n');
      fail(`the daemon compile failed (exit ${code}); log ${log}\n${tail}`);
    }
    // Built beside the live `bin/`, never over it: the old instance keeps running until the new one is known to be usable.
    const bin = slotBinNew(ROOT, slot);
    rmSync(bin, { recursive: true, force: true });
    mkdirSync(bin, { recursive: true });
    exitHooks.push(() => rmSync(bin, { recursive: true, force: true }));
    for (const [from, to] of [
      ['fy', 'fy'],
      ['fyd', 'fyd'],
      ['fyd-browser-worker', 'fyd-browser-worker'],
    ] as const) {
      const built = join(tree, 'dist', 'bin', `${from}-linux-x64-baseline`);
      if (!existsSync(built)) fail(`the compile did not produce ${built}`);
      const target = join(bin, to);
      rmSync(target, { force: true });
      host(['cp', '--', built, target]);
      host(['chmod', '755', target]);
    }
    const origin = appOrigin(pr);
    if (!readFileSync(join(bin, 'fyd')).includes(Buffer.from(origin))) fail(`${origin} is not compiled into fyd`);
    return mergeCommit;
  } finally {
    removeTree(repoDir, tree);
  }
}

function removeTree(repoDir: string, tree: string): void {
  if (existsSync(tree)) host(['git', 'worktree', 'remove', '--force', tree], { cwd: repoDir });
  rmSync(tree, { recursive: true, force: true });
  host(['git', 'worktree', 'prune'], { cwd: repoDir });
}

const repoRoot = (): string => {
  const top = host(['git', 'rev-parse', '--show-toplevel'], { cwd: import.meta.dir }).out.trim();
  return top === '' ? fail('fy-try must run from a checkout of the repository') : top;
};

// ─── the swap ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Set when a personal-login check failed: the instance must then STAY stopped, whatever a rollback would restore. */
let loginProofFailed = false;
/** The slot `up` is working on, once chosen: a signal stops that slot's build unit (by its exact name) too. */
let upSlot: number | undefined;

/**
 * Stop the old instance, move its `bin/` aside and put the checked `bin.new/` in its place. From here a failure rolls back:
 * the old binaries return (so `slots.json`, which still names the old sha, tells the truth) and, if the old instance was
 * running, it is started again.
 */
function swapIn(slot: number): void {
  const bin = slotBin(ROOT, slot);
  const next = slotBinNew(ROOT, slot);
  const old = slotBinOld(ROOT, slot);
  const wasRunning = unitActive(slot);
  const hadBin = existsSync(bin);
  stopFerrets(slot);
  stopUnit(slot);
  rmSync(old, { recursive: true, force: true });
  if (hadBin) renameSync(bin, old);
  renameSync(next, bin);
  exitHooks.push(() => {
    if (!hadBin) return; // a first build: the slot itself is given back by the other hook
    stopUnit(slot);
    rmSync(bin, { recursive: true, force: true });
    if (existsSync(old)) renameSync(old, bin);
    if (wasRunning && !loginProofFailed) host(['systemd-run', ...daemonUnitArgs(pathsOf(slot))]);
  });
}

/** The new sha is recorded: the old binaries are no longer needed and nothing is left to undo. */
function swapDone(slot: number): void {
  exitHooks.splice(0);
  rmSync(slotBinOld(ROOT, slot), { recursive: true, force: true });
}

// ─── up ──────────────────────────────────────────────────────────────────────────────────────────────────────────

async function up(pr: number, noApp: boolean, want: number | undefined): Promise<void> {
  // Ctrl-C or a kill mid-build must undo the same things a failure does: the build tree, the half-built `bin.new/`, a reserved
  // slot that has no build yet. (`fail` runs the hooks once; so does this.)
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.on(signal, () => {
      console.error(`\n${signal}: stopping \`up\` and undoing what it started`);
      if (upSlot !== undefined) host(['systemctl', '--user', 'stop', buildUnitName(upSlot)]);
      for (const hook of exitHooks.splice(0)) hook();
      process.exit(code);
    });
  }
  const early = hostAccountProblems();
  if (early.length > 0) failProof(undefined, early, false);
  const pull = readPull(pr);
  const refusal = refusePull(pr, pull);
  if (refusal !== undefined) fail(refusal);
  const mergeCommit = pull.mergeCommit ?? fail('no merge commit');
  mkdirSync(ROOT, { recursive: true, mode: 0o700 });

  const chosen = await withLock(() => {
    const records = readSlots();
    const choice = chooseSlot(records, pr, want);
    if (choice.kind === 'full') return fail(fullSentence(choice.taken));
    const previous = records.find(record => record.slot === choice.slot);
    writeSlots(upsertSlot(records, { ...(previous ?? { created: new Date().toISOString() }), pr, slot: choice.slot }));
    return { slot: choice.slot, reused: choice.kind === 'reuse' };
  });
  const { slot } = chosen;
  upSlot = slot;
  step(
    `PR ${pr} → slot ${slot} (port ${slotPort(slot)}, ${chosen.reused ? 'rebuilding in place: same home, same identity' : 'new'})`,
  );
  // A slot whose first build never finished has nothing worth keeping: give it back, folder and all.
  exitHooks.push(() => {
    if (readSlots().find(record => record.slot === slot)?.sha !== undefined) return;
    writeSlots(dropSlot(readSlots(), slot));
    if (slotRoot(ROOT, slot) === join(ROOT, String(slot)))
      rmSync(slotRoot(ROOT, slot), { recursive: true, force: true });
  });

  ensureSlice();
  const appPromise: Promise<AppRun | undefined> = noApp
    ? Promise.resolve(undefined)
    : (step(`starting the app workflow ${WORKFLOW} for PR ${pr}`), buildApp(pr));
  const appSettled = appPromise.then(
    run => ({ run }) as const,
    (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }) as const,
  );
  const repoDir = repoRoot();
  const built = await buildDaemon(pr, slot, mergeCommit, repoDir);
  const app = await appSettled;
  if ('error' in app) {
    fail(`the app build failed, so nothing was started: ${app.error}`);
  }
  const appRun = 'run' in app ? app.run : undefined;

  // Everything that could fail before the old instance is touched has passed: the compile, the origin in the new binaries
  // and the app deploy. Only now is the running instance stopped and the new `bin.new/` put in its place.
  const paths = pathsOf(slot);
  swapIn(slot);
  mkdirSync(slotHome(ROOT, slot), { recursive: true, mode: 0o700 });
  step(`starting ${unitName(slot)} in ${SLICE}`);
  const started = host(['systemd-run', ...daemonUnitArgs(paths)]);
  if (started.code !== 0) fail(`systemd-run failed: ${started.err.trim()}`);
  await waitReady(slot);

  seed(slot);
  const problems = proveLinked(slot);
  const after = hostAccountProblems();
  if (problems.length + after.length > 0) failProof(slot, [...problems, ...after], true);

  await withLock(() =>
    writeSlots(
      upsertSlot(readSlots(), {
        ...(readSlots().find(record => record.slot === slot) ?? { created: new Date().toISOString(), pr, slot }),
        sha: built,
        ...(appRun === undefined ? {} : { appRunId: appRun.id }),
      }),
    ),
  );
  swapDone(slot);

  console.log('');
  for (const line of sliceProof()) console.log(`  ${line}`);
  for (const runtime of listRuntimes(slot)) {
    const home = hostCredentialHome(runtime.harness, USER_HOME) ?? '?';
    console.log(
      `  ${runtime.name}: credential home ${home} (store host)${runtime.launchable ? '' : ', not launchable yet (needs sign-in)'}`,
    );
  }
  console.log('');
  console.log(`✅ PR ${pr} is up`);
  console.log(`  slot ${slot} · port ${slotPort(slot)} · unit ${unitName(slot)} · built from ${short(built)}`);
  console.log(`  link ${appLink(pr)}${noApp ? '  (no app was built: --no-app)' : ''}`);
  console.log(`  next: fy-try pair ${pr}`);
}

/** The seeds, each behind the instance check. */
function seed(slot: number): void {
  step('seeding gate.yaml (no passkey) and limits.yaml (limits off)');
  for (const [file, text] of [
    ['gate.yaml', gateYaml()],
    ['limits.yaml', limitsYaml()],
  ] as const) {
    assertInstance(slot);
    const wrote = fyCall(slot, ['config', 'write', file], { input: text });
    if (wrote.code !== 0 || !wrote.out.includes('in effect'))
      fail(`writing ${file} failed: ${(wrote.out + wrote.err).trim()}`);
  }
  const states = configStates(json(fyCall(slot, ['config', 'status', '--json']).out));
  for (const file of ['gate.yaml', 'limits.yaml']) {
    if (states[file] !== 'ok') fail(`${file} is not in effect (state ${states[file] ?? 'missing'})`);
  }

  const have = new Set(listRuntimes(slot).map(runtime => runtime.harness));
  for (const harness of ['claude-code', 'codex']) {
    if (have.has(harness)) continue;
    step(`linking ${harness}`);
    assertInstance(slot);
    const linked = fyCall(slot, ['runtime', 'link', harness, '--yes', '--json']);
    if (linked.code !== 0 || !linkExecuted(json(linked.out))) {
      failProof(
        slot,
        [`${harness}: runtime link did not run (${linked.err.trim().split('\n')[0] ?? 'no answer'})`],
        true,
      );
    }
  }

  const sample = slotSample(ROOT, slot);
  if (!existsSync(join(sample, '.git'))) {
    mkdirSync(sample, { recursive: true });
    writeFileSync(join(sample, 'README.md'), '# sample\n\nA folder to try this instance in. Safe to change.\n');
    const git = (args: readonly string[]): Ran =>
      host(['git', '-C', sample, '-c', 'user.name=fy-try', '-c', 'user.email=fy-try@localhost', ...args]);
    git(['init', '--quiet']);
    git(['add', 'README.md']);
    git(['commit', '--quiet', '-m', 'sample']);
  }
  step('registering the sample project');
  assertInstance(slot);
  const project = fyCall(slot, ['project', 'add', sample, '--name', 'sample', '--json']);
  if (project.code !== 0)
    console.log(`  (the sample project was not registered: ${project.err.trim().split('\n')[0] ?? 'no answer'})`);
}

// ─── pair ────────────────────────────────────────────────────────────────────────────────────────────────────────

function clearScreen(): void {
  process.stdout.write(CLEAR_SCREEN);
  // A clear leaves tmux's own history in place: expired codes would stay readable to any ferret that reads this pane.
  if (process.env.TMUX !== undefined) host(['tmux', 'clear-history']);
}

async function pair(pr: number): Promise<void> {
  const record = readSlots().find(item => item.pr === pr);
  if (record === undefined) fail(`PR ${pr} has no instance; run: fy-try up ${pr}`);
  const slot = record?.slot ?? 0;
  if (!unitActive(slot)) fail(`${unitName(slot)} is not running; run: fy-try up ${pr}`);
  const pull = readPull(pr);
  const header = pairHeader(pr, pull.title, record?.sha);
  const deadline = Date.now() + PAIR_LOOP_LIMIT_MS;
  let leaving = false;
  const leave = (): void => {
    leaving = true;
    clearScreen();
  };
  process.on('SIGINT', () => {
    leave();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    leave();
    process.exit(143);
  });

  clearScreen();
  console.log(header);
  console.log('Waiting for this instance to find the hosted relay, so the link works from your phone…');
  // The probe's code is never shown: it is read for one sentence and dropped, and it expires unused.
  const relayDeadline = Date.now() + 90_000;
  for (;;) {
    const probe = fyCall(slot, ['pair', '--no-wait']);
    if (relayDiscovered(probe.out)) break;
    if (Date.now() > relayDeadline) {
      leave();
      fail(
        'this instance has not found the hosted relay after 90 s, so a phone could not use a link; try again in a minute',
      );
    }
    await Bun.sleep(3000);
  }

  while (Date.now() < deadline && !leaving) {
    clearScreen();
    console.log(header);
    console.log(pairFallbackLine(pr));
    console.log('');
    const began = Date.now();
    const outcome = fyCall(slot, ['pair'], { inherit: true });
    if (outcome.code === 0) {
      clearScreen();
      console.log(pairedSentence(pr));
      return;
    }
    // The screen held a live code: a Ctrl-C ends the loop at once and wipes it, and never mints another.
    if (outcome.signal !== undefined) {
      leave();
      process.exit(130);
    }
    // `fy pair` may catch the Ctrl-C and exit by itself; our own handler then runs on this turn of the event loop.
    await Bun.sleep(100);
    if (!unitActive(slot)) {
      clearScreen();
      fail(`${unitName(slot)} stopped; run: fy-try up ${pr}`);
    }
    // A call that ends at once is not a dead code, it is a refusal: do not spin.
    if (Date.now() - began < 5000) await Bun.sleep(3000);
  }
  clearScreen();
  console.log(`No device paired in ${PAIR_LOOP_LIMIT_MS / 60_000} minutes, so this stopped. Run: fy-try pair ${pr}`);
  process.exit(1);
}

// ─── status ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The processes in the slice's scopes whose environment names this slot's home. */
function scopePidsOf(slot: number): readonly number[] {
  const group = host(['systemctl', '--user', 'show', SLICE, '-p', 'ControlGroup', '--value']).out.trim();
  const dir = `/sys/fs/cgroup${group}`;
  if (group === '' || !existsSync(dir)) return [];
  const mark = Buffer.from(`${slotHome(ROOT, slot)}/`);
  const found: number[] = [];
  for (const entry of readdirSync(dir).filter(name => name.endsWith('.scope'))) {
    for (const text of readFileSync(join(dir, entry, 'cgroup.procs'), 'utf8').split('\n')) {
      const pid = Number(text);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      try {
        if (readFileSync(`/proc/${pid}/environ`).includes(mark)) found.push(pid);
      } catch {
        // it just exited
      }
    }
  }
  return found;
}

function instanceRss(slot: number): string {
  const pid = host(['systemctl', '--user', 'show', unitName(slot), '-p', 'MainPID', '--value']).out.trim();
  if (!/^[1-9]\d*$/u.test(pid)) return '-';
  const rows = host(['ps', '-eo', 'pid=,ppid=,rss='])
    .out.trim()
    .split('\n')
    .map(line => line.trim().split(/\s+/u).map(Number))
    .filter(([a, b, c]) => a !== undefined && b !== undefined && c !== undefined && [a, b, c].every(Number.isFinite))
    .map(([pid, ppid, rssKiB]) => ({ pid: pid ?? 0, ppid: ppid ?? 0, rssKiB: rssKiB ?? 0 }));
  // tmux puts each ferret in a scope of its own, beside the unit, with no parent link back to it: those are found by the
  // slot's home appearing in their environment (CLAUDE_CONFIG_DIR, FY_MEDIA_DIR), and counted with their children.
  return formatKiB(descendantsRss(rows, [Number(pid), ...scopePidsOf(slot)]));
}

function status(): void {
  const records = readSlots();
  if (records.length === 0) {
    console.log('no test instances (fy-try up <pr>)');
    return;
  }
  for (const record of records) {
    const state = host(['systemctl', '--user', 'is-active', unitName(record.slot)]).out.trim() || 'unknown';
    const current = (() => {
      const run = host(['gh', 'api', `repos/${REPO}/pulls/${record.pr}`]);
      return run.code === 0 ? parsePull(json(run.out))?.mergeCommit : undefined;
    })();
    console.log(
      [
        `PR ${record.pr}`,
        `slot ${record.slot}`,
        `port ${slotPort(record.slot)}`,
        `${unitName(record.slot)} ${state}`,
        rebuildVerdict(record.sha, current),
        `rss ${state === 'active' ? instanceRss(record.slot) : '-'}`,
        appLink(record.pr),
      ].join(' · '),
    );
  }
}

// ─── down ────────────────────────────────────────────────────────────────────────────────────────────────────────

async function down(pr: number): Promise<void> {
  const record = readSlots().find(item => item.pr === pr);
  if (record === undefined) fail(`PR ${pr} has no instance`);
  const slot = record?.slot ?? 0;
  stopFerrets(slot);
  stopUnit(slot);
  removeTree(repoRoot(), buildTree(ROOT, pr));
  rmSync(join(ROOT, 'build', `pr-${pr}.log`), { force: true });
  const root = slotRoot(ROOT, slot);
  if (root !== join(ROOT, String(slot))) fail('refusing to remove an unexpected path');
  rmSync(root, { recursive: true, force: true });
  await withLock(() => writeSlots(dropSlot(readSlots(), slot)));
  console.log(`✅ PR ${pr} is down: ${unitName(slot)} stopped, ${root} removed, slot ${slot} is free`);
}

// ─── main ────────────────────────────────────────────────────────────────────────────────────────────────────────

const usage = `usage:
  fy-try up <pr> [--no-app] [--slot=0-2]   build the PR and start its test instance
  fy-try pair <pr>            show a fresh pairing link until a device pairs
  fy-try status               every instance
  fy-try down <pr>            stop an instance and remove it`;

async function main(argv: readonly string[]): Promise<void> {
  const [verb, ...rest] = argv;
  const flags = rest.filter(arg => arg.startsWith('--'));
  const operands = rest.filter(arg => !arg.startsWith('--'));
  const pr = parsePr(operands[0]);
  if (verb === 'status') return status();
  if (verb === 'up' || verb === 'pair' || verb === 'down') {
    if (pr === undefined || operands.length !== 1) return fail(`${verb} needs one PR number\n${usage}`);
    const badSlot = flags.find(flag => flag.startsWith('--slot=') && parseSlotFlag(flag) === undefined);
    if (verb === 'up' && badSlot !== undefined) {
      return fail(`${badSlot}: there are only slots 0 to ${MAX_SLOTS - 1}, so --slot takes one of those\n${usage}`);
    }
    const unknown = flags.filter(
      flag => !(verb === 'up' && (flag === '--no-app' || parseSlotFlag(flag) !== undefined)),
    );
    if (unknown.length > 0) return fail(`unknown option ${unknown.join(' ')}\n${usage}`);
    const slotFlag = flags.find(flag => flag.startsWith('--slot='));
    if (verb === 'up')
      return up(pr, flags.includes('--no-app'), slotFlag === undefined ? undefined : parseSlotFlag(slotFlag));
    return verb === 'pair' ? pair(pr) : down(pr);
  }
  return fail(usage);
}

await main(process.argv.slice(2));

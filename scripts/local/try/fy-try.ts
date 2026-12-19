#!/usr/bin/env bun
/**
 * `fy-try`: one real Ferretry 5.0 test instance per pull request, on this box, each inside a Docker container
 * (design: the try-links DESIGN.md §3–§7; the container model replaces the systemd units).
 *
 *   fy-try login claude|codex   sign a dedicated TRY login in, on the host, with the harness's own CLI
 *   fy-try login status         whether each try login is signed in and allowed
 *   fy-try up <pr> [--no-app]   build the PR's merge commit, start its container, seed it, prove the logins are personal
 *   fy-try pair <pr>            the loop the owner meets in a terminal: a fresh pairing link until one is redeemed
 *   fy-try link <pr> --out <f>  write ONE connect link (two hours, any fy-try instance) into a 0600 file, printing nothing secret
 *   fy-try status               one line per slot
 *   fy-try down <pr>            remove the container and everything of the instance
 *
 * THE RULES THIS FILE KEEPS (each one is a measured failure of something simpler):
 *   - A test instance can touch only what is mounted into its container: `/nix/store` read-only (never `/nix`: its `var/`
 *     holds the nix-daemon socket), its own binaries read-only, its
 *     own home, and the dedicated TRY logins (`~/.fy-try/logins/…`, never the owner's own `~/.claude`, `~/.claude.json` or
 *     `~/.codex` unless `--real-logins` is asked for one PR). No docker socket, not privileged,
 *     bridge network, no published port, no added capability, uid 1000. The tool reads that back from `docker inspect`
 *     after every start and refuses an instance that differs.
 *   - Every `fy` call at an instance is a `docker exec` into its container: the container's environment is the only one the
 *     call has (nothing of the caller's), and nothing can start a stray daemon on the host.
 *   - PR code never runs on the host: the compile is a throwaway container (`fy-try-build-<slot>`) over an exported copy
 *     of the merge commit. The toolchain it uses comes from a TRUSTED checkout of the base branch, never from the PR.
 *   - Containers are removed by their exact name (`fy-try-<slot>`, `fy-try-build-<slot>`). No pattern, no prune, no pkill.
 *   - Nothing here prints a pairing code (it goes to the terminal through `fy pair` itself) or an account address.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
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
  type LoginHarness,
  type LoginMode,
  type LoginState,
  LOGIN_HARNESSES,
  REAL_LOGINS_WARNING,
  CLEAR_SCREEN,
  IMAGE,
  SAMPLE_SCRIPT,
  MAX_SLOTS,
  type ListedRun,
  PAIR_LOOP_LIMIT_MS,
  REPO,
  type SlotPaths,
  type SlotRecord,
  accountProblem,
  appLink,
  appOrigin,
  baseTree,
  slotsUnreadableSentence,
  buildsAsTry,
  parseLinkArgs,
  buildContainerName,
  buildRunArgs,
  buildTree,
  bunCacheVolume,
  chooseSlot,
  claudeAccount,
  codexAccount,
  configStates,
  containerName,
  containerProblems,
  daemonServes,
  dropSlot,
  envNames,
  envProblem,
  environNames,
  execFyArgs,
  findAppRun,
  fullSentence,
  gateYaml,
  homeProblem,
  hostCredentialHome,
  isBunCacheVolumeName,
  loginArgs,
  loginChildEnv,
  loginDoneText,
  loginState,
  loginStateText,
  loginTerminalProblem,
  credentialFiles,
  instanceMounts,
  loginsLabel,
  mountSourceProblems,
  parseLoginHarness,
  rollbackLogins,
  slotLoginsLabel,
  stagingRoot,
  tamperedText,
  tooLargeText,
  tryClaudeJson,
  tryCodexAuth,
  tryLoginDirs,
  tryLoginsRefusal,
  inHome,
  instanceRunArgs,
  isTryContainerName,
  limitsYaml,
  linkExecuted,
  applyProofFailure,
  seedsToWrite,
  loginPlainHostProblem,
  proofFailurePlan,
  nixStoreDirs,
  pairFallbackLine,
  pairHeader,
  pairTerminalProblem,
  pairedSentence,
  parseAllowedAccounts,
  parseInspect,
  parsePr,
  parsePull,
  parseRuntimes,
  parseSlotFlag,
  parseSlots,
  plainText,
  rebuildVerdict,
  refusePull,
  relayDiscovered,
  reportedHome,
  sampleDir,
  serializeSlots,
  short,
  slotBin,
  slotBinNew,
  slotBinOld,
  slotHome,
  slotPort,
  slotRoot,
  upsertSlot,
  wasInterrupted,
  workflowUrl,
} from './lib.ts';
import {
  ensureDir,
  placeCredential,
  readCapFor,
  safeReadFile,
  safeReadJson,
  sweepStaging,
  withStagingUntilSignal,
  type TrackedChild,
} from './login-files.ts';
import { readSlotLoginYaml } from './slot-files.ts';
import { copyBuiltFile } from './safe-copy.ts';
import { runLink } from './link-run.ts';
import { acquireLinkLock, forgetLinkFile, linkLockPath, writeLinkFile } from './link-files.ts';

// ─── the machine ─────────────────────────────────────────────────────────────────────────────────────────────────

// No environment variable steers any of these: the root is where `rm -rf` and the allowlist live, the repository is whose
// code is built, and the home is what every container runs as.
const USER_HOME = homedir();
const ROOT = join(USER_HOME, '.fy-try');
const SLOTS_FILE = join(ROOT, 'slots.json');
const WORKFLOW = APP_WORKFLOW;
const READY_TIMEOUT_MS = 90_000;
const APP_TIMEOUT_MS = 25 * 60_000;
const DOCKERFILE = join(import.meta.dir, 'Dockerfile');
const DOCKERFILE_LABEL = 'fy-try.dockerfile';

/** What a failure undoes before it exits (a slot reserved for a build that never finished). */
const exitHooks: (() => void)[] = [];

const fail = (message: string): never => {
  console.error(`❌ ${message}`);
  for (const hook of exitHooks.splice(0)) hook();
  process.exit(1);
};
const step = (message: string): void => console.log(`▸ ${message}`);
const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)} s`;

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

/** A host-side tool (gh, git, docker, direnv) with this process's own environment. Never used to run PR code. */
function host(
  cmd: readonly string[],
  options: { cwd?: string; input?: string; env?: Readonly<Record<string, string>> } = {},
): Ran {
  const [file, ...args] = cmd;
  const run = spawnSync(file ?? '', args, {
    cwd: options.cwd,
    ...(options.env === undefined ? {} : { env: options.env }),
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
 * The host's nix profile `bin`, resolved ON THE HOST: the home symlink is not mounted into a container, but the store path
 * it points at is (through `/nix`). `readlink -f ~/.nix-profile` is this.
 */
const profileBin = (): string => {
  try {
    return `${realpathSync(join(USER_HOME, '.nix-profile'))}/bin`;
  } catch {
    return fail(
      `${join(USER_HOME, '.nix-profile')} does not resolve, so no tool (tmux, git, claude, codex) could be found`,
    );
  }
};

// ─── docker ──────────────────────────────────────────────────────────────────────────────────────────────────────

const docker = (args: readonly string[], options: { input?: string } = {}): Ran => host(['docker', ...args], options);

/** Remove one container by EXACT name. Any other name is refused: this box runs dozens of containers that are not ours. */
function removeContainer(name: string): void {
  if (!isTryContainerName(name)) fail(`refusing to remove a container named ${name}`);
  docker(['rm', '--force', name]);
}

/** Remove one PR's bun cache volume by EXACT name (a name of any other shape is refused). */
function removeBunCache(pr: number): void {
  const name = bunCacheVolume(pr);
  if (!isBunCacheVolumeName(name)) fail(`refusing to remove a volume named ${name}`);
  docker(['volume', 'rm', '--force', name]);
}

const containerRunning = (slot: number): boolean =>
  docker(['inspect', '--format', '{{.State.Running}}', containerName(slot)]).out.trim() === 'true';

/**
 * THE ONE HELPER. A `docker exec` into the slot's container: its environment is the container's own (five names, nothing of
 * ours), and `FY_URL` pins the address. `inherit` hands the terminal to the call (a pairing screen).
 */
function fyCall(slot: number, args: readonly string[], options: { input?: string; inherit?: boolean } = {}): Ran {
  const tty = options.inherit === true && process.stdin.isTTY === true && process.stdout.isTTY === true;
  const run = spawnSync('docker', [...execFyArgs(slot, args, { stdin: options.input !== undefined || tty, tty })], {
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

/**
 * Before every write at an instance: its container is running, and the daemon that answers on its port says its home is the
 * container's. Anything else stops the write.
 */
function assertInstance(slot: number): void {
  if (!containerRunning(slot)) fail(`${containerName(slot)} is not running; refusing to write to slot ${slot}`);
  const status = fyCall(slot, ['config', 'status', '--json']);
  if (reportedHome(json(status.out)) !== inHome(USER_HOME)) {
    fail(
      `the daemon in ${containerName(slot)} does not report ${inHome(USER_HOME)} as its home; refusing to write (${status.err.trim() || 'no answer'})`,
    );
  }
}

/** The one local image: built from `Dockerfile` when it is missing or the Dockerfile changed. Returns how long a build took. */
function ensureImage(): string | undefined {
  const text = readFileSync(DOCKERFILE, 'utf8');
  const label = createHash('sha256').update(text).digest('hex').slice(0, 16);
  const have = docker(['image', 'inspect', '--format', `{{index .Config.Labels "${DOCKERFILE_LABEL}"}}`, IMAGE]);
  if (have.code === 0 && have.out.trim() === label) return undefined;
  const started = Date.now();
  step(`building the base image ${IMAGE}`);
  // The Dockerfile goes in on stdin: no build context is sent, so nothing of this folder can end up in the image.
  const built = docker(['build', '--quiet', '--label', `${DOCKERFILE_LABEL}=${label}`, '--tag', IMAGE, '-'], {
    input: text,
  });
  if (built.code !== 0)
    fail(`building ${IMAGE} failed: ${(built.err || built.out).trim().split('\n').slice(-5).join('\n')}`);
  return seconds(started);
}

// ─── state ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The slot table, read without following a link: one record per PR. */
function readSlots(): readonly SlotRecord[] {
  const read = safeReadFile(SLOTS_FILE);
  if (read.kind === 'missing') return [];
  if (read.kind !== 'ok') return fail(slotsUnreadableSentence(SLOTS_FILE, read.kind));
  return parseSlots(read.text);
}

function writeSlots(records: readonly SlotRecord[]): void {
  mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  const temp = `${SLOTS_FILE}.${process.pid}`;
  writeFileSync(temp, serializeSlots(records), { mode: 0o600 });
  renameSync(temp, SLOTS_FILE);
}

/** One `fy-try` changes the slot table at a time: a directory is the lock (its creation is atomic). */
async function withLock<T>(
  action: () => T,
  { name = '.lock', staleMs = 120_000, waitMs = 30_000 }: { name?: string; staleMs?: number; waitMs?: number } = {},
): Promise<T> {
  const lock = join(ROOT, name);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > staleMs) rmSync(lock, { recursive: true, force: true });
      } catch {
        // the holder just released it
      }
      if (Date.now() > deadline) fail('another fy-try holds the lock ' + name + '; try again in a moment');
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

const ALLOWED_PATH = join(ROOT, 'allowed-accounts');
const readAllowed = (): ReadonlySet<string> | undefined =>
  existsSync(ALLOWED_PATH) ? parseAllowedAccounts(readFileSync(ALLOWED_PATH, 'utf8')) : undefined;

/** The accounts of the owner's own logins (`--real-logins`), read from his own files. */
function realAccounts(): Readonly<Record<LoginHarness, AccountFacts>> {
  return {
    claude: claudeAccount(readJsonFile(join(USER_HOME, '.claude.json'))),
    codex: codexAccount(readJsonFile(join(USER_HOME, '.codex', 'auth.json'))),
  };
}

const accountOf = (harness: LoginHarness, value: unknown): AccountFacts =>
  harness === 'claude' ? claudeAccount(value) : codexAccount(value);

/**
 * One try login's state. A container writes these files, so they are read without following a link: a link, FIFO or other
 * non-plain file is `tampered` and is never read.
 */
function tryLoginState(harness: LoginHarness): LoginState {
  const path = harness === 'claude' ? tryClaudeJson(ROOT) : tryCodexAuth(ROOT);
  const read = safeReadJson(path, readCapFor(harness === 'claude' ? '.claude.json' : 'auth.json'));
  if (read.tampered) return { kind: 'tampered', path };
  if (read.tooLarge) return { kind: 'tooLarge', path };
  return loginState(accountOf(harness, read.value), readAllowed());
}

const tryLoginStates = (): Readonly<Record<LoginHarness, LoginState>> => ({
  claude: tryLoginState('claude'),
  codex: tryLoginState('codex'),
});

/**
 * The accounts a container of this mode would hold, checked against the allowlist and the liftoff rules. Names only; no
 * address is ever printed. Try mode: both try logins signed in and allowed, or one sentence (sign them in first).
 */
function accountProblems(mode: LoginMode): readonly string[] {
  if (mode === 'try') {
    const refusal = tryLoginsRefusal(tryLoginStates());
    return refusal === undefined ? [] : [refusal];
  }
  if (!existsSync(ALLOWED_PATH)) return [`${ALLOWED_PATH} does not exist`];
  const allowed = parseAllowedAccounts(readFileSync(ALLOWED_PATH, 'utf8'));
  const problems: string[] = [];
  for (const [name, facts] of Object.entries(realAccounts())) {
    const problem = accountProblem(facts, allowed);
    if (problem !== undefined) problems.push(`${name}: ${ACCOUNT_PROBLEM_SENTENCE[problem]}`);
  }
  return problems;
}

/** True when this `up` call is a REBUILD: the slot's home existed before the call, so none of it is this call's to remove. */
let rebuilding = false;
/** The runtime names THIS call linked (`runtime link`): the only runtimes a failed check may remove. */
const linkedThisCall: string[] = [];

/**
 * A login problem after the swap. The new container is removed, and so is any runtime THIS call linked; nothing else in the
 * instance's home (runtimes, logins, profiles, projects, config) is touched, new instance or rebuild. On a rebuild the old
 * instance is started again by the exit hooks, unless the problem is a safety one (the environment or the account): then the
 * slot stays stopped. With no slot (the check before anything is built) there is nothing to remove.
 */
function failProof(slot: number | undefined, problems: readonly string[], safetyProblem: boolean): never {
  loginProofFailed = true;
  if (slot === undefined) return fail(`personal-login check failed:\n  - ${problems.join('\n  - ')}`);
  const plan = proofFailurePlan({ rebuild: rebuilding, linkedThisCall, safetyProblem });
  loginProofFailed = !plan.restartOld;
  applyProofFailure(plan, {
    removeRuntime: name => void fyCall(slot, ['runtime', 'rm', name, '--yes']),
    removeContainer: () => removeContainer(containerName(slot)),
  });
  const outcome = rebuilding
    ? `the instance's home was left exactly as it was${plan.restartOld ? ', and the old instance is started again' : ', and the old instance stays stopped'}`
    : `${plan.removeRuntimes.length > 0 ? 'the runtimes this call linked were removed, ' : ''}the new instance was removed`;
  return fail(`personal-login check failed (${outcome}):\n  - ${problems.join('\n  - ')}`);
}

/** The logins THIS `up` call starts its container with: `try` unless `--real-logins` was given. A rebuild never inherits the old mode. */
let upLogins: LoginMode = 'try';

function listRuntimes(slot: number) {
  return parseRuntimes(json(fyCall(slot, ['runtime', 'ls', '--json']).out));
}

/** After linking: each runtime is a plain host login, and the daemon that read the homes could not have been pointed elsewhere. */
function proveLinked(slot: number): { readonly safety: readonly string[]; readonly logins: readonly string[] } {
  const problems: string[] = [];
  const loginProblems: string[] = [];
  const inspected = json(docker(['inspect', containerName(slot)]).out);
  const facts = parseInspect(inspected);
  const declared = envProblem(envNames(facts?.env ?? []));
  if (declared !== undefined) problems.push(declared);
  // The truth of the running process, not what was declared: PID 1 (the init) holds the environment the daemon inherited.
  const live = environNames(docker(['exec', containerName(slot), 'cat', '/proc/1/environ']).out).filter(name =>
    /^(CLAUDE_|CODEX_|FY_SESSION|FY_TOKEN|FY_CREDENTIAL|FY_URL)/u.test(name),
  );
  if (live.length > 0)
    problems.push(`the running daemon's environment holds ${live.map(name => plainText(name)).join(', ')}`);
  const runtimes = listRuntimes(slot);
  for (const harness of ['claude-code', 'codex']) {
    const runtime = runtimes.find(item => item.harness === harness);
    if (runtime === undefined) {
      loginProblems.push(`${harness}: no runtime was linked`);
      continue;
    }
    const expected = hostCredentialHome(harness, USER_HOME);
    // The slot home, the runtime list and every name in them are the container's word: the login id must be one plain
    // entry name, no folder on the way may be a link, and a link, a FIFO or an oversized file is never followed or waited on.
    const read = readSlotLoginYaml(slotHome(ROOT, slot), runtime.loginId);
    if (read.kind === 'refused') {
      loginProblems.push(`${harness}: the login is unknown, it was not used (${plainText(read.sentence, 400)})`);
      continue;
    }
    const text = read.kind === 'ok' ? read.text : '';
    const why = runtime.store !== 'host' ? 'it is not store: host' : loginPlainHostProblem(text);
    if (why !== undefined || expected === undefined) {
      loginProblems.push(
        `${harness}: the login ${plainText(runtime.loginId)} is not the plain host sign-in (store ${plainText(runtime.store)}): ${plainText(why ?? 'the harness has no host home', 300)}`,
      );
    }
  }
  return { safety: problems, logins: loginProblems };
}

// ─── the containers ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Every running ferret of this instance, stopped by id, so a rebuild or a down leaves no agent behind. Stopped is not
 * deleted: the ferrets stay in the instance's home and can be resumed. Returns the ids it stopped.
 */
function stopFerrets(slot: number): readonly string[] {
  if (!containerRunning(slot)) return [];
  const stopped: string[] = [];
  const listed = json(fyCall(slot, ['ps', '--json']).out);
  const rows = Array.isArray(listed) ? listed : ((listed as { ferrets?: unknown } | undefined)?.ferrets ?? []);
  for (const row of rows as { id?: unknown }[]) {
    if (typeof row.id === 'string' && /^[\w-]+$/u.test(row.id)) {
      fyCall(slot, ['stop', row.id]);
      stopped.push(row.id);
    }
  }
  return stopped;
}

async function waitReady(slot: number): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!containerRunning(slot)) {
      const log = docker(['logs', '--tail', '8', containerName(slot)]);
      fail(`${containerName(slot)} stopped while starting:\n${(log.out + log.err).trim()}`);
    }
    if (daemonServes(json(fyCall(slot, ['daemon', 'status', '--json']).out))) return;
    await Bun.sleep(500);
  }
  return fail(`${containerName(slot)} was not serving after ${READY_TIMEOUT_MS / 1000} s`);
}

/** What `docker inspect` says about the running instance, against the allowed shape. Refuses (and removes) an instance that differs. */
function proveContainer(slot: number): void {
  const facts = parseInspect(json(docker(['inspect', containerName(slot)]).out));
  const problems =
    facts === undefined
      ? ['docker inspect did not describe the container']
      : containerProblems(facts, pathsOf(slot), profileBin(), upLogins);
  if (problems.length > 0) {
    loginProofFailed = true;
    removeContainer(containerName(slot));
    fail(`${containerName(slot)} is not the container it must be, so it was removed:\n  - ${problems.join('\n  - ')}`);
  }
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
 * The directories of the pinned toolchain, asked of a TRUSTED checkout: `~/.fy-try/base`, a worktree of the base branch
 * that fy-try keeps current. direnv and nix run there and nowhere else: never on a PR's tree, whose `.envrc` and flake are
 * the code under test. The build container gets the `/nix/store` entries of that PATH (through its read-only `/nix`).
 */
function toolchainDirs(repoDir: string): readonly string[] {
  // A minimal environment: the caller's own PATH (its /nix/store entries) must not become part of the build's toolchain, and
  // direnv/nix evaluate a flake the caller's variables could steer. Only HOME and the folders of the three tools it needs.
  const tool = (name: string): string => Bun.which(name) ?? fail(`${name} was not found on PATH`);
  const nixDefault = '/nix/var/nix/profiles/default/bin';
  const env = {
    HOME: USER_HOME,
    LANG: 'C.UTF-8',
    PATH: [
      ...new Set([
        dirname(tool('direnv')),
        dirname(tool('git')),
        ...(existsSync(nixDefault) ? [nixDefault] : []),
        '/usr/bin',
        '/bin',
      ]),
    ].join(':'),
  };
  const fetched = host(
    ['git', 'fetch', '--quiet', 'origin', `+refs/heads/${BASE_BRANCH}:refs/remotes/origin/${BASE_BRANCH}`],
    { cwd: repoDir, env },
  );
  if (fetched.code !== 0) fail(`git fetch of ${BASE_BRANCH} failed: ${fetched.err.trim()}`);
  const base = baseTree(ROOT);
  const target = `origin/${BASE_BRANCH}`;
  const placed = existsSync(join(base, '.git'))
    ? host(['git', 'checkout', '--quiet', '--detach', target], { cwd: base, env })
    : host(['git', 'worktree', 'add', '--quiet', '--detach', base, target], { cwd: repoDir, env });
  if (placed.code !== 0) fail(`could not place the trusted base checkout at ${base}: ${placed.err.trim()}`);
  host(['direnv', 'allow', base], { env });
  const asked = host(['direnv', 'exec', base, 'sh', '-c', 'printf %s "$PATH"'], { env });
  const dirs = nixStoreDirs(asked.out);
  if (dirs.length === 0) fail(`the base checkout's dev shell gave no /nix/store tools: ${asked.err.trim()}`);
  return dirs;
}

/** Fetch the PR's merge ref, export it, build it in a throwaway container, copy the three binaries into the slot. */
async function buildDaemon(
  pr: number,
  slot: number,
  mergeCommit: string,
  repoDir: string,
  tryBuild: boolean,
): Promise<string> {
  const fetch = host(['git', 'fetch', '--quiet', 'origin', `refs/pull/${pr}/merge`], { cwd: repoDir });
  if (fetch.code !== 0) fail(`git fetch of PR ${pr}'s merge ref failed: ${fetch.err.trim()}`);
  const fetched = host(['git', 'rev-parse', 'FETCH_HEAD'], { cwd: repoDir }).out.trim();
  if (fetched !== mergeCommit) {
    fail(
      `PR ${pr}'s merge ref is ${short(fetched)} but GitHub says ${short(mergeCommit)}: the PR just moved; run again`,
    );
  }
  // One at a time: two `up`s must not race on the base checkout's index lock. A first nix evaluation can be slow.
  const toolDirs = await withLock(() => toolchainDirs(repoDir), {
    name: '.base-lock',
    staleMs: 15 * 60_000,
    waitMs: 10 * 60_000,
  });
  const tree = buildTree(ROOT, pr);
  rmSync(tree, { recursive: true, force: true });
  mkdirSync(tree, { recursive: true });
  exitHooks.push(() => rmSync(tree, { recursive: true, force: true }));
  // An export, not a worktree: a worktree's `.git` points back into the host's repository, which the build must not see.
  const exported = host(['sh', '-c', 'git -C "$1" archive "$2" | tar -x -C "$3"', 'sh', repoDir, mergeCommit, tree]);
  if (exported.code !== 0) fail(`exporting ${short(mergeCommit)} failed: ${exported.err.trim()}`);
  const log = join(ROOT, 'build', `pr-${pr}.log`);
  try {
    const stamp = host(['git', '-C', repoDir, 'log', '-1', '--format=%ct', mergeCommit]).out.trim();
    if (!/^[1-9][0-9]{0,15}$/u.test(stamp)) fail(`no commit time for ${short(mergeCommit)}`);
    const compiling = Date.now();
    step(`building PR ${pr} (${short(mergeCommit)}) in container ${buildContainerName(slot)}`);
    const code = await new Promise<number>(resolve => {
      const child = spawn('docker', [...buildRunArgs(slot, pr, tree, toolDirs, stamp, tryBuild)], {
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
    step(`built in ${seconds(compiling)}`);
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
      const target = join(bin, to);
      rmSync(target, { force: true });
      // The tree was written by PR code: a link, a FIFO or a hard link there is refused, never followed (`cp` would follow).
      const refused = copyBuiltFile(tree, built, target);
      if (refused !== undefined) fail(refused);
    }
    const origin = appOrigin(pr);
    if (!readFileSync(join(bin, 'fyd')).includes(Buffer.from(origin))) fail(`${origin} is not compiled into fyd`);
    return mergeCommit;
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

const repoRoot = (): string => {
  const top = host(['git', 'rev-parse', '--show-toplevel'], { cwd: import.meta.dir }).out.trim();
  return top === '' ? fail('fy-try must run from a checkout of the repository') : top;
};

// ─── the swap ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Set when a check failed after the swap: the instance must then STAY removed, whatever a rollback would restore. */
let loginProofFailed = false;
/** The slot `up` is working on, once chosen: a signal removes that slot's build container (by its exact name) too. */
let upSlot: number | undefined;

/**
 * Remove the old container, move its `bin/` aside and put the checked `bin.new/` in its place. From here a failure rolls
 * back: the old binaries return (so `slots.json`, which still names the old sha, tells the truth) and, if the old instance
 * was running, it is started again.
 */
/** A path's real path, or `undefined` when it cannot be resolved. */
const realPathOrUndefined = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

/** The sentences against starting a container of this mode now: a try-login source that is not exactly its own path. */
const mountProblems = (slot: number, mode: LoginMode): readonly string[] =>
  mountSourceProblems(instanceMounts(pathsOf(slot), mode), ROOT, realPathOrUndefined);

/**
 * Start the OLD container again after a failed rebuild. The mode is decided by this call alone (`rollbackLogins`): a legacy
 * record never brings back the owner's real homes. If the try logins are missing or a source is not where it should be, the
 * slot stays stopped, with a sentence.
 */
function restartOld(slot: number, mode: LoginMode, oldRecord: LoginMode | undefined): void {
  const name = containerName(slot);
  if (mode === 'try') {
    const refusal = tryLoginsRefusal(tryLoginStates());
    if (refusal !== undefined) {
      console.error(`${name} was left stopped (a rollback never uses the owner's real logins):\n  ${refusal}`);
      return;
    }
  }
  const problems = mountProblems(slot, mode);
  if (problems.length > 0) {
    console.error(`${name} was left stopped:\n  - ${problems.join('\n  - ')}`);
    return;
  }
  if (mode === 'try' && oldRecord !== 'try') {
    console.error(
      `${name} is restarted with the TRY logins, not the owner's real ones (this call did not ask for --real-logins)`,
    );
  }
  docker([...instanceRunArgs(pathsOf(slot), profileBin(), mode)]);
}

function swapIn(slot: number): void {
  const bin = slotBin(ROOT, slot);
  const next = slotBinNew(ROOT, slot);
  const old = slotBinOld(ROOT, slot);
  const wasRunning = containerRunning(slot);
  const oldRecord = readSlots().find(record => record.slot === slot)?.logins;
  const rollbackMode = rollbackLogins(upLogins, oldRecord);
  const hadBin = existsSync(bin);
  const stopped = stopFerrets(slot);
  if (stopped.length > 0) {
    step(
      `stopped ${stopped.length} ferret${stopped.length === 1 ? '' : 's'} (${stopped.join(', ')}) because the binary changes: they are kept, not deleted, and can be resumed once the new instance is up`,
    );
  }
  removeContainer(containerName(slot));
  rmSync(old, { recursive: true, force: true });
  if (hadBin) renameSync(bin, old);
  renameSync(next, bin);
  exitHooks.push(() => {
    if (!hadBin) return; // a first build: the slot itself is given back by the other hook
    removeContainer(containerName(slot));
    rmSync(bin, { recursive: true, force: true });
    if (existsSync(old)) renameSync(old, bin);
    if (wasRunning && !loginProofFailed) restartOld(slot, rollbackMode, oldRecord);
  });
}

/** The new sha is recorded: the old binaries are no longer needed and nothing is left to undo. */
function swapDone(slot: number): void {
  exitHooks.splice(0);
  rmSync(slotBinOld(ROOT, slot), { recursive: true, force: true });
}

// ─── up ──────────────────────────────────────────────────────────────────────────────────────────────────────────

async function up(pr: number, noApp: boolean, want: number | undefined, logins: LoginMode): Promise<void> {
  upLogins = logins;
  // Ctrl-C or a kill mid-build must undo the same things a failure does: the build tree, the half-built `bin.new/`, a reserved
  // slot that has no build yet, and the build container. (`fail` runs the hooks once; so does this.)
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.on(signal, () => {
      console.error(`\n${signal}: stopping \`up\` and undoing what it started`);
      if (upSlot !== undefined) removeContainer(buildContainerName(upSlot));
      for (const hook of exitHooks.splice(0)) hook();
      process.exit(code);
    });
  }
  // Before anything is built: the logins this container would hold must be personal ones (try mode: signed in and allowed).
  const early = accountProblems(logins);
  if (early.length > 0) failProof(undefined, early, false);
  if (logins === 'real') console.log(REAL_LOGINS_WARNING);
  const pull = readPull(pr);
  const refusal = refusePull(pr, pull);
  if (refusal !== undefined) fail(refusal);
  const mergeCommit = pull.mergeCommit ?? fail('no merge commit');
  mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  mkdirSync(join(ROOT, 'build'), { recursive: true });

  // A rebuild: the slot's home is already there. None of it (runtimes, logins, profiles, projects, config) is this call's to
  // remove or rewrite, whatever a check says.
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
  const homeExisted = existsSync(slotHome(ROOT, slot));
  rebuilding = chosen.reused || homeExisted;
  step(
    `PR ${pr} → slot ${slot} (port ${slotPort(slot)}, ${chosen.reused ? 'rebuilding in place: same home, same identity' : 'new'})`,
  );
  // A slot whose first build never finished has nothing worth keeping: give it back, folder and all.
  exitHooks.push(() => {
    if (readSlots().find(record => record.slot === slot)?.sha !== undefined) return;
    if (rebuilding) return; // a home that was there before this call is never given back, folder or record
    writeSlots(dropSlot(readSlots(), slot));
    if (slotRoot(ROOT, slot) === join(ROOT, String(slot)))
      rmSync(slotRoot(ROOT, slot), { recursive: true, force: true });
  });

  const imageTime = ensureImage();
  if (imageTime !== undefined) step(`image ${IMAGE} built in ${imageTime}`);
  const appPromise: Promise<AppRun | undefined> = noApp
    ? Promise.resolve(undefined)
    : (step(`starting the app workflow ${WORKFLOW} for PR ${pr}`), buildApp(pr));
  const appSettled = appPromise.then(
    run => ({ run }) as const,
    (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }) as const,
  );
  const repoDir = repoRoot();
  const built = await buildDaemon(pr, slot, mergeCommit, repoDir, buildsAsTry());
  const app = await appSettled;
  if ('error' in app) {
    fail(`the app build failed, so nothing was started: ${app.error}`);
  }
  const appRun = 'run' in app ? app.run : undefined;

  // Everything that could fail before the old instance is touched has passed: the compile, the origin in the new binaries
  // and the app deploy. Only now is the running instance removed and the new `bin.new/` put in its place.
  const paths = pathsOf(slot);
  swapIn(slot);
  mkdirSync(slotHome(ROOT, slot), { recursive: true, mode: 0o700 });
  if (logins === 'try') ensureLoginDirs();
  const sources = mountProblems(slot, logins);
  if (sources.length > 0) fail(`not starting ${containerName(slot)}:\n  - ${sources.join('\n  - ')}`);
  step(`starting ${containerName(slot)}`);
  const booting = Date.now();
  const started = docker([...instanceRunArgs(paths, profileBin(), logins)]);
  if (started.code !== 0) fail(`docker run failed: ${started.err.trim()}`);
  await waitReady(slot);
  step(`ready in ${seconds(booting)}`);
  proveContainer(slot);

  seed(slot);
  const proof = proveLinked(slot);
  const after = accountProblems(logins);
  if (proof.safety.length + proof.logins.length + after.length > 0) {
    failProof(slot, [...proof.safety, ...proof.logins, ...after], proof.safety.length + after.length > 0);
  }

  await withLock(() =>
    writeSlots(
      upsertSlot(readSlots(), {
        ...(readSlots().find(record => record.slot === slot) ?? { created: new Date().toISOString(), pr, slot }),
        sha: built,
        logins,
        ...(appRun === undefined ? {} : { appRunId: appRun.id }),
      }),
    ),
  );
  swapDone(slot);

  console.log('');
  for (const runtime of listRuntimes(slot)) {
    const home = hostCredentialHome(runtime.harness, USER_HOME) ?? '?';
    console.log(
      `  ${plainText(runtime.name)}: credential home ${home} (store host)${runtime.launchable ? '' : ', not launchable yet (needs sign-in)'}`,
    );
  }
  console.log('');
  console.log(`✅ PR ${pr} is up`);
  console.log(
    `  slot ${slot} · port ${slotPort(slot)} · container ${containerName(slot)} · built from ${short(built)}`,
  );
  console.log(`  ${loginsLabel(logins)}`);
  console.log(`  link ${appLink(pr)}${noApp ? '  (no app was built: --no-app)' : ''}`);
  console.log(`  next: fy-try pair ${pr}`);
}

/** The seeds, each behind the instance check. */
function seed(slot: number): void {
  // A rebuild rewrites no config: a file that exists is the owner's by now (they may have changed it, or it may be held or
  // broken), so a rebuild writes gate.yaml and limits.yaml ONLY when the file is absent from the home. That is read from the
  // disk, never from `config status`, so a status that fails or does not parse cannot turn into a rewrite. A new instance is
  // seeded as before.
  const configDir = join(slotHome(ROOT, slot), 'config');
  const present = (file: string): boolean => {
    try {
      lstatSync(join(configDir, file));
      return true;
    } catch {
      return false;
    }
  };
  const wanted = seedsToWrite(rebuilding, present, ['gate.yaml', 'limits.yaml']);
  step(
    wanted.length > 0
      ? `seeding ${wanted.join(' and ')} (gate: no passkey, limits: off)`
      : 'gate.yaml and limits.yaml already exist: a rebuild never rewrites them, so they are left as they are',
  );
  for (const [file, text] of [
    ['gate.yaml', gateYaml()],
    ['limits.yaml', limitsYaml()],
  ] as const) {
    if (!wanted.includes(file)) continue;
    assertInstance(slot);
    const wrote = fyCall(slot, ['config', 'write', file], { input: text });
    if (wrote.code !== 0 || !wrote.out.includes('in effect'))
      fail(`writing ${file} failed: ${(wrote.out + wrote.err).trim()}`);
  }
  // Only what this call wrote is proven in effect; an existing file on a rebuild is the owner's and is not judged here.
  if (wanted.length > 0) {
    const states = configStates(json(fyCall(slot, ['config', 'status', '--json']).out));
    for (const file of wanted) {
      if (states[file] !== 'ok') fail(`${file} is not in effect (state ${states[file] ?? 'missing'})`);
    }
  }

  const have = new Set(listRuntimes(slot).map(runtime => runtime.harness));
  for (const harness of ['claude-code', 'codex']) {
    if (have.has(harness)) continue;
    step(`linking ${harness}`);
    assertInstance(slot);
    const before = new Set(listRuntimes(slot).map(runtime => runtime.name));
    const linked = fyCall(slot, ['runtime', 'link', harness, '--yes', '--json']);
    // Whatever this call made is recorded by name before anything is judged, so a failure removes exactly that.
    for (const runtime of listRuntimes(slot)) if (!before.has(runtime.name)) linkedThisCall.push(runtime.name);
    if (linked.code !== 0 || !linkExecuted(json(linked.out))) {
      failProof(
        slot,
        [`${harness}: runtime link did not run (${linked.err.trim().split('\n')[0] ?? 'no answer'})`],
        false,
      );
    }
  }

  // The folder is made but NOT registered: the person does the Project step themselves and picks it from the list.
  step(`making the sample folder ${sampleDir(USER_HOME)} (not registered as a project: pick it in the Project step)`);
  const made = docker(['exec', containerName(slot), 'sh', '-c', SAMPLE_SCRIPT, 'sh', sampleDir(USER_HOME)]);
  if (made.code !== 0) fail(`could not make the sample folder: ${(made.err || made.out).trim()}`);
}

// ─── login ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** `~/.fy-try/logins` and its folders, each 0700 (`mkdir` mode is masked by umask, so it is set again). */
function ensureLoginDirs(): void {
  ensureDir(ROOT);
  for (const dir of tryLoginDirs(ROOT)) ensureDir(dir);
}

/**
 * Sign one try login in, ON THE HOST, with the trusted harness CLI: never in a container, never PR code. The child gets a
 * minimal environment (its own home, PATH, TERM, LANG), so nothing of the caller's login steers it to the real one.
 *
 * It signs in into a FRESH staging home (`~/.fy-try/staging/<harness>-…`, 0700, never mounted into any container), not into
 * the try-login folder: a container can write that folder, and a harness writing there would follow a planted link onto any
 * file of the owner's and would load config and `.env` a container wrote. The account is proved on the staging files; only the
 * credential files are then placed into the try login, by temp file and `rename`, which never follows a link. Staging is
 * deleted whatever happens.
 */
async function login(harness: LoginHarness): Promise<void> {
  const terminal = loginTerminalProblem(process.stdin.isTTY === true, process.stdout.isTTY === true);
  if (terminal !== undefined) fail(terminal);
  const command = harness === 'claude' ? 'claude' : 'codex';
  const binary = Bun.which(command) ?? fail(`${command} was not found on PATH`);
  ensureLoginDirs();
  // Folders an earlier login left behind (a SIGKILL, a crash) are old news: sweep them before this one adds its own.
  const swept = sweepStaging(stagingRoot(ROOT));
  if (swept > 0) console.log(`swept ${swept} stale sign-in staging folder${swept === 1 ? '' : 's'}`);
  // A login that is already signed in and allowed is never touched: signing in again could replace it.
  const already = tryLoginState(harness);
  if (already.kind === 'allowed') {
    console.log(`${harness} try login is already signed in (allowed); nothing to do`);
    return;
  }
  if (already.kind === 'tampered' || already.kind === 'tooLarge') {
    console.log(
      `${(already.kind === 'tampered' ? tamperedText : tooLargeText)(already.path)}\n  (this sign-in replaces that file; whatever a link there pointed to is not touched)`,
    );
  }
  // Ctrl-C, SIGTERM and SIGHUP end the harness, delete this call's staging folder, and only then exit (130 / 143 / 129).
  const problem = await withStagingUntilSignal(stagingRoot(ROOT), harness, (staging, track) =>
    signInAndPlace(harness, binary, staging, track),
  );
  if (problem !== undefined) fail(problem);
}

/**
 * The harness's own sign-in, run with the terminal handed to it. It is a real child (not `spawnSync`) so a signal reaches this
 * process's handler while it runs; the exit is `{ status, signal }` as `spawnSync` reports it.
 */
function runSignIn(
  binary: string,
  env: Readonly<Record<string, string>>,
  track: (child: TrackedChild) => void,
  harness: LoginHarness,
): Promise<{ readonly status: number | null; readonly signal: string | null }> {
  return new Promise(resolve => {
    const child = spawn(binary, [...loginArgs(harness)], { env: { ...env }, stdio: 'inherit' });
    const exited = new Promise<unknown>(done => {
      child.once('close', done);
      child.once('error', done);
    });
    track({ kill: signal => child.kill(signal), exited });
    child.once('error', () => resolve({ status: null, signal: null }));
    child.once('close', (status, signal) => resolve({ status, signal }));
  });
}

/** The sign-in in `staging`, the proof on its files, then the placement. Returns a sentence when it stops, else `undefined`. */
async function signInAndPlace(
  harness: LoginHarness,
  binary: string,
  staging: string,
  track: (child: TrackedChild) => void,
): Promise<string | undefined> {
  const command = harness === 'claude' ? 'claude' : 'codex';
  if (harness === 'codex') ensureDir(join(staging, 'codex'));
  step(`signing in the try ${harness} login (a sign-in of its own; your real ${command} login is not touched)`);
  const run = await runSignIn(binary, loginChildEnv(harness, staging, process.env), track, harness);
  if (run.status !== 0) return `${command} login did not finish (exit ${run.status ?? run.signal ?? '?'})`;
  const files = credentialFiles(harness, staging, ROOT);
  const account = files.at(-1);
  if (account === undefined) return `${harness}: no account file is known`;
  const read = safeReadJson(account.from, readCapFor(account.name));
  if (read.tampered) return `${harness}: the sign-in left a file that is not a plain file; nothing was kept`;
  if (read.tooLarge) return `${harness}: ${tooLargeText(account.from)}; nothing was kept`;
  const state = loginState(accountOf(harness, read.value), readAllowed());
  if (state.kind !== 'allowed') return loginDoneText(harness, state);
  for (const file of files) {
    const refused = placeCredential(file.from, file.toDir, file.name);
    if (refused !== undefined) return `${harness}: ${refused}`;
  }
  console.log(loginDoneText(harness, state));
  if (harness === 'claude')
    console.log(
      '  A try instance that is running keeps the old .claude.json until its next `fy-try up` (the file is replaced, not edited).',
    );
  return undefined;
}

function loginStatus(): void {
  const states = tryLoginStates();
  for (const harness of LOGIN_HARNESSES) console.log(`${harness}: ${loginStateText(states[harness])}`);
}

// ─── pair ────────────────────────────────────────────────────────────────────────────────────────────────────────

function clearScreen(): void {
  process.stdout.write(CLEAR_SCREEN);
  // A clear leaves tmux's own history in place: expired codes would stay readable to any ferret that reads this pane.
  if (process.env.TMUX !== undefined) host(['tmux', 'clear-history']);
}

async function pair(pr: number): Promise<void> {
  const terminal = pairTerminalProblem(process.stdin.isTTY === true, process.stdout.isTTY === true);
  if (terminal !== undefined) fail(terminal);
  const record = readSlots().find(item => item.pr === pr);
  if (record === undefined) fail(`PR ${pr} has no instance; run: fy-try up ${pr}`);
  const slot = record?.slot ?? 0;
  if (!containerRunning(slot)) fail(`${containerName(slot)} is not running; run: fy-try up ${pr}`);
  takeMinterLock(slot);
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
    // The screen held a live code: a Ctrl-C ends the loop at once and wipes it, and never mints another. Through a
    // container's tty the Ctrl-C is not a signal of ours but the exit status 130 of the call.
    if (wasInterrupted(outcome.code, outcome.signal)) {
      leave();
      process.exit(130);
    }
    // `fy pair` may catch the Ctrl-C and exit by itself; our own handler then runs on this turn of the event loop.
    await Bun.sleep(100);
    if (!containerRunning(slot)) {
      clearScreen();
      fail(`${containerName(slot)} stopped; run: fy-try up ${pr}`);
    }
    // A call that ends at once is not a dead code, it is a refusal: do not spin.
    if (Date.now() - began < 5000) await Bun.sleep(3000);
  }
  clearScreen();
  console.log(`No device paired in ${PAIR_LOOP_LIMIT_MS / 60_000} minutes, so this stopped. Run: fy-try pair ${pr}`);
  process.exit(1);
}

// ─── link ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One minter per instance: `link` and `pair` both take this, and give it back on every way out. */
function takeMinterLock(slot: number): void {
  const lock = acquireLinkLock(linkLockPath(slotRoot(ROOT, slot)));
  if (!lock.held) {
    fail(
      `another fy-try link or pair is minting codes on ${containerName(slot)} (pid ${lock.holder}); a second minter would replace the code the first is showing. Wait for it, or stop it.`,
    );
    return;
  }
  process.on('exit', () => lock.release());
}

/**
 * `link <pr> --out <file>`: mint ONE code on the instance and write ONLY its link into the file (the steps are `runLink`'s). The
 * mint is `fy pair --no-wait` in the container with its output held in memory. Nothing here prints the link, the code or the
 * screen: the only output is a sentence saying where the file is and how long the link lasts.
 */
async function link(request: Extract<ReturnType<typeof parseLinkArgs>, { kind: 'mint' }>): Promise<void> {
  const outcome = await runLink(
    {
      record: pr => readSlots().find(item => item.pr === pr),
      running: containerRunning,
      mint: slot => fyCall(slot, ['pair', '--no-wait']),
      devices: slot => {
        const listed = fyCall(slot, ['device', 'ls', '--json']);
        return listed.code === 0 ? json(listed.out) : undefined;
      },
      write: (file, line, replace) => writeLinkFile(file, line, { replace }),
      forget: file => forgetLinkFile(file),
      lock: slot => {
        const lock = acquireLinkLock(linkLockPath(slotRoot(ROOT, slot)));
        if (!lock.held) {
          return `another fy-try link or pair is minting codes on ${containerName(slot)} (pid ${lock.holder}); a second minter would replace the code the first is showing. Wait for it, or stop it.`;
        }
        process.on('exit', () => lock.release());
        return undefined;
      },
      say: line => console.log(line),
      now: () => Date.now(),
      sleep: ms => Bun.sleep(ms),
      onStop: stop => {
        for (const [signal, code] of [
          ['SIGINT', 130],
          ['SIGTERM', 143],
        ] as const)
          process.on(signal, () => {
            stop(signal, code);
            process.exit(code);
          });
      },
    },
    request,
  );
  if (!outcome.ok) return fail(outcome.sentence);
  if (outcome.exitCode !== 0) process.exit(outcome.exitCode);
}

/** `link <pr> --forget <file>`: delete a link file, only if it is a plain file of yours. */
function forgetLink(file: string): void {
  const refused = forgetLinkFile(file);
  if (refused !== undefined) return fail(refused);
  console.log(`deleted ${file}`);
}

// ─── status ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** `docker stats` for the one container: the memory it uses against its cap. */
function instanceMemory(slot: number): string {
  const stats = docker(['stats', '--no-stream', '--format', '{{.MemUsage}}', containerName(slot)]);
  return stats.code === 0 ? stats.out.trim() : '-';
}

function status(): void {
  const records = readSlots();
  if (records.length === 0) {
    console.log('no test instances (fy-try up <pr>)');
    return;
  }
  for (const record of records) {
    const state = docker(['inspect', '--format', '{{.State.Status}}', containerName(record.slot)]);
    const running = state.code === 0 ? state.out.trim() : 'absent';
    const current = (() => {
      const run = host(['gh', 'api', `repos/${REPO}/pulls/${record.pr}`]);
      return run.code === 0 ? parsePull(json(run.out))?.mergeCommit : undefined;
    })();
    console.log(
      [
        `PR ${record.pr}`,
        `slot ${record.slot}`,
        `port ${slotPort(record.slot)}`,
        `${containerName(record.slot)} ${running}`,
        rebuildVerdict(record.sha, current),
        slotLoginsLabel(record.logins),
        `mem ${running === 'running' ? instanceMemory(record.slot) : '-'}`,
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
  removeContainer(containerName(slot));
  removeContainer(buildContainerName(slot));
  removeBunCache(pr);
  rmSync(buildTree(ROOT, pr), { recursive: true, force: true });
  rmSync(join(ROOT, 'build', `pr-${pr}.log`), { force: true });
  const root = slotRoot(ROOT, slot);
  if (root !== join(ROOT, String(slot))) fail('refusing to remove an unexpected path');
  rmSync(root, { recursive: true, force: true });
  await withLock(() => writeSlots(dropSlot(readSlots(), slot)));
  console.log(
    `✅ PR ${pr} is down: ${containerName(slot)} removed, ${bunCacheVolume(pr)} removed, ${root} removed, slot ${slot} is free`,
  );
}

// ─── main ────────────────────────────────────────────────────────────────────────────────────────────────────────

const usage = `usage:
  fy-try login claude|codex   sign in a try login (once; personal accounts only)
  fy-try login status         is each try login signed in and allowed?
  fy-try up <pr> [--no-app] [--slot=0-2] [--real-logins]
                              build the PR and start its test instance with the try logins
                              (--real-logins: the owner's REAL logins; only on request, one ready PR at a time)
                              (--owner-asked is accepted and ignored: every build is a try build)
  fy-try pair <pr>            show a fresh pairing link until a device pairs
  fy-try link <pr> --out <file> [--replace] [--roll <minutes>]
                              write ONE connect link (a two-hour link, real logins or not)
                              into a new 0600 file; never prints it. --roll keeps it fresh until a device pairs
  fy-try link <pr> --forget <file>   delete such a file
  fy-try status               every instance
  fy-try down <pr>            remove an instance and everything of it`;

async function main(argv: readonly string[]): Promise<void> {
  // `os.homedir()` reads $HOME, and every mount path is built from it: it must be uid 1000's own passwd home.
  const homeRefusal = homeProblem(USER_HOME, readFileSync('/etc/passwd', 'utf8'));
  if (homeRefusal !== undefined) fail(homeRefusal);
  const [verb, ...rest] = argv;
  const flags = rest.filter(arg => arg.startsWith('--'));
  const operands = rest.filter(arg => !arg.startsWith('--'));
  const pr = parsePr(operands[0]);
  if (verb === 'status') return status();
  if (verb === 'login') {
    if (flags.length > 0 || operands.length !== 1) return fail(`login takes claude, codex or status\n${usage}`);
    if (operands[0] === 'status') return loginStatus();
    const harness = parseLoginHarness(operands[0]);
    return harness === undefined ? fail(`login takes claude, codex or status\n${usage}`) : login(harness);
  }
  if (verb === 'link') {
    const request = parseLinkArgs(rest);
    if (request.kind === 'refused') return fail(request.sentence);
    return request.kind === 'forget' ? forgetLink(request.file) : link(request);
  }
  if (verb === 'up' || verb === 'pair' || verb === 'down') {
    if (pr === undefined || operands.length !== 1) return fail(`${verb} needs one PR number\n${usage}`);
    const badSlot = flags.find(flag => flag.startsWith('--slot=') && parseSlotFlag(flag) === undefined);
    if (verb === 'up' && badSlot !== undefined) {
      return fail(`${badSlot}: there are only slots 0 to ${MAX_SLOTS - 1}, so --slot takes one of those\n${usage}`);
    }
    const unknown = flags.filter(
      flag =>
        !(
          verb === 'up' &&
          (flag === '--no-app' ||
            flag === '--real-logins' ||
            flag === '--owner-asked' ||
            parseSlotFlag(flag) !== undefined)
        ),
    );
    if (unknown.length > 0) return fail(`unknown option ${unknown.join(' ')}\n${usage}`);
    const slotFlag = flags.find(flag => flag.startsWith('--slot='));
    const mode: LoginMode = flags.includes('--real-logins') ? 'real' : 'try';
    if (verb === 'up')
      return up(pr, flags.includes('--no-app'), slotFlag === undefined ? undefined : parseSlotFlag(slotFlag), mode);
    return verb === 'pair' ? pair(pr) : down(pr);
  }
  return fail(usage);
}

await main(process.argv.slice(2));

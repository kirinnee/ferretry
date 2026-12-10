/**
 * The pure parts of `fy-try`: which slot a PR gets, what every environment holds, which accounts may be shared, and how
 * the daemon's answers are read. Nothing here touches the disk, the network or a process: `fy-try.ts` does that, and
 * hands what it read to these functions, so each rule below is tested without a daemon.
 */

/** The one repository a try instance is ever built from. Not configurable: a different value would be a way to run foreign code. */
export const REPO = 'kirinnee/ferretry';
/** The base branch a try instance may be built for. */
export const BASE_BRANCH = 'rebuild/5.0-after';
/** The app workflow, and the run title it sets (`run-name: try PR ${{ inputs.pr }}`): the only way a run is matched to a PR. */
export const APP_WORKFLOW = 'pwa-pages-try.yaml';
export const appRunTitle = (pr: number): string => `try PR ${pr}`;
export const workflowUrl = (): string => `https://github.com/${REPO}/actions/workflows/${APP_WORKFLOW}`;
/** How long `up` waits for the dispatched app run to show up in the run list. */
export const APP_RUN_APPEAR_MS = 60_000;
/** How many instances may be live at once; a fourth is refused (eviction is a later piece). */
export const MAX_SLOTS = 3;
/** Slot `n` listens on `BASE_PORT + n`. 7457 is the owner's fy5, so nothing here is near it. */
export const BASE_PORT = 7600;
/** The one systemd slice every instance and every build runs in. */
export const SLICE = 'fy_try.slice';
export const SLICE_PROPERTIES = { CPUWeight: 20, IOWeight: 10, MemoryMax: '20G' } as const;
/** What each instance unit may use: the cap covers the daemon; the slice caps all three together. */
export const UNIT_PROPERTIES = { MemoryHigh: '6G', MemoryMax: '8G', TasksMax: 4096 } as const;
export const BUILD_PROPERTIES = { MemoryMax: '8G', CPUWeight: 20 } as const;
export const BUILD_TARGET = 'linux-x64-baseline';
/** A pairing loop gives up after this long. */
export const PAIR_LOOP_LIMIT_MS = 30 * 60 * 1000;

// ─── names, ports, origins ───────────────────────────────────────────────────────────────────────────────────────

export const slotNumbers = (): readonly number[] => Array.from({ length: MAX_SLOTS }, (_, slot) => slot);
export const slotPort = (slot: number): number => BASE_PORT + slot;
export const unitName = (slot: number): string => `fy-try-${slot}`;
export const buildUnitName = (slot: number): string => `fy-try-build-${slot}`;
export const slotRoot = (root: string, slot: number): string => `${root}/${slot}`;
/** The daemon's home. It is a folder of its own INSIDE the slot, because a daemon refuses a home that holds other files. */
export const slotHome = (root: string, slot: number): string => `${slotRoot(root, slot)}/home`;
export const slotBin = (root: string, slot: number): string => `${slotRoot(root, slot)}/bin`;
/** Where a rebuild is made and checked while the old `bin/` still runs, and where the old one waits during the swap. */
export const slotBinNew = (root: string, slot: number): string => `${slotBin(root, slot)}.new`;
export const slotBinOld = (root: string, slot: number): string => `${slotBin(root, slot)}.old`;
export const slotSample = (root: string, slot: number): string => `${slotRoot(root, slot)}/sample`;
export const slotUrl = (slot: number): string => `http://127.0.0.1:${slotPort(slot)}`;
/** The hosted app of one PR: the bare link, no secret in it. */
export const appOrigin = (pr: number): string => `https://try-pr-${pr}.ferretry-try.pages.dev`;
export const appLink = (pr: number): string => `${appOrigin(pr)}/`;
export const pairFallbackLink = (pr: number): string => `${appOrigin(pr)}/pair`;
export const buildTree = (root: string, pr: number): string => `${root}/build/pr-${pr}`;

/** The PR number as written on a command line: whole, positive, no sign, no spaces. */
export function parsePr(text: string | undefined): number | undefined {
  if (text === undefined || !/^[1-9][0-9]{0,8}$/u.test(text)) return undefined;
  return Number(text);
}

/** `--slot=N` as written on a command line: one digit naming a real slot (0 … MAX_SLOTS-1), else `undefined`. */
export function parseSlotFlag(flag: string): number | undefined {
  const match = /^--slot=([0-9])$/u.exec(flag);
  const slot = match?.[1] === undefined ? undefined : Number(match[1]);
  return slot !== undefined && slot < MAX_SLOTS ? slot : undefined;
}

/** A title from the network is text for a terminal: C0 and C1 control characters (escape sequences included) are dropped. */
export const printable = (text: string): string =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '');

// ─── slots ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SlotRecord {
  readonly pr: number;
  readonly slot: number;
  /** The merge commit the daemon was built from; absent while the first build runs. */
  readonly sha?: string;
  readonly created: string;
  /** The app workflow run, absent with `--no-app`. */
  readonly appRunId?: number;
}

export type SlotChoice =
  | { readonly kind: 'reuse'; readonly slot: number }
  | { readonly kind: 'new'; readonly slot: number }
  | { readonly kind: 'full'; readonly taken: readonly { readonly slot: number; readonly pr: number }[] };

/** The PR's own slot when it has one (same home, same identity, so the owner stays paired), else the lowest free one. */
export function chooseSlot(records: readonly SlotRecord[], pr: number, want?: number): SlotChoice {
  const own = records.find(record => record.pr === pr);
  if (own !== undefined) return { kind: 'reuse', slot: own.slot };
  const used = new Set(records.map(record => record.slot));
  // `--slot N` asks for one slot (a live check wants a known port); a taken or unknown one is refused, never swapped.
  if (want !== undefined) {
    return want >= 0 && want < MAX_SLOTS && !used.has(want) ? { kind: 'new', slot: want } : fullFor(records);
  }
  const free = slotNumbers().find(slot => !used.has(slot));
  return free === undefined ? fullFor(records) : { kind: 'new', slot: free };
}

const fullFor = (records: readonly SlotRecord[]): SlotChoice => ({
  kind: 'full',
  taken: [...records].sort((a, b) => a.slot - b.slot).map(record => ({ slot: record.slot, pr: record.pr })),
});

export const fullSentence = (taken: readonly { slot: number; pr: number }[]): string =>
  `no slot is free for this request (${taken.map(t => `slot ${t.slot} = PR ${t.pr}`).join(', ')}); ` +
  'run `fy-try down <pr>` for one of those first (automatic eviction is a later piece)';

/** The `slots.json` text → records, dropping anything malformed (the file is ours, but a half-written one must not crash). */
export function parseSlots(text: string | undefined): readonly SlotRecord[] {
  if (text === undefined) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  const slots = (value as { slots?: unknown } | null)?.slots;
  if (!Array.isArray(slots)) return [];
  const records: SlotRecord[] = [];
  for (const item of slots as Record<string, unknown>[]) {
    const { pr, slot, sha, created, appRunId } = item ?? {};
    if (typeof pr !== 'number' || typeof slot !== 'number' || typeof created !== 'string') continue;
    if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_SLOTS) continue;
    records.push({
      pr,
      slot,
      created,
      ...(typeof sha === 'string' ? { sha } : {}),
      ...(typeof appRunId === 'number' ? { appRunId } : {}),
    });
  }
  return records;
}

export const upsertSlot = (records: readonly SlotRecord[], next: SlotRecord): readonly SlotRecord[] =>
  [...records.filter(record => record.slot !== next.slot), next].sort((a, b) => a.slot - b.slot);
export const dropSlot = (records: readonly SlotRecord[], slot: number): readonly SlotRecord[] =>
  records.filter(record => record.slot !== slot);
export const serializeSlots = (records: readonly SlotRecord[]): string =>
  `${JSON.stringify({ slots: records }, null, 2)}\n`;

// ─── the pull request ────────────────────────────────────────────────────────────────────────────────────────────

export interface PullFacts {
  readonly state: string;
  readonly base: string;
  readonly title: string;
  readonly mergeCommit?: string;
  readonly head: string;
  /** `owner/name` of the repository the PR's branch lives in; absent when GitHub says none (a deleted fork). */
  readonly headRepo?: string;
  readonly mergeable: boolean | null;
}

/** What `gh api repos/<repo>/pulls/<n>` said, reduced to what a try needs. `undefined` when it is not a pull request. */
export function parsePull(value: unknown): PullFacts | undefined {
  const pull = value as {
    state?: unknown;
    title?: unknown;
    base?: { ref?: unknown };
    head?: { sha?: unknown; repo?: { full_name?: unknown } | null };
    merge_commit_sha?: unknown;
    mergeable?: unknown;
  } | null;
  if (typeof pull?.state !== 'string' || typeof pull.title !== 'string') return undefined;
  if (typeof pull.base?.ref !== 'string' || typeof pull.head?.sha !== 'string') return undefined;
  const mergeable = typeof pull.mergeable === 'boolean' ? pull.mergeable : null;
  return {
    state: pull.state,
    base: pull.base.ref,
    title: pull.title,
    head: pull.head.sha,
    ...(typeof pull.head.repo?.full_name === 'string' ? { headRepo: pull.head.repo.full_name } : {}),
    mergeable,
    ...(typeof pull.merge_commit_sha === 'string' && pull.merge_commit_sha !== ''
      ? { mergeCommit: pull.merge_commit_sha }
      : {}),
  };
}

/** Why this PR cannot be built, as a sentence; `undefined` when it can. */
export function refusePull(pr: number, pull: PullFacts): string | undefined {
  // First, before anything else is said about it: a PR from another repository is someone else's code, and building it
  // runs that code as the owner on this box. The repository must be exactly ours; no head repository (deleted fork) is not.
  if (pull.headRepo !== REPO) {
    return `PR ${pr} comes from ${pull.headRepo === undefined ? 'a repository GitHub no longer lists' : 'another repository'}; a fork PR is never built on this box, because building it would run a stranger's code as you (only branches of ${REPO} are built)`;
  }
  if (pull.state !== 'open') return `PR ${pr} is ${pull.state}, not open`;
  if (pull.base !== BASE_BRANCH) return `PR ${pr} targets ${pull.base}; fy-try builds only PRs into ${BASE_BRANCH}`;
  if (pull.mergeCommit === undefined) {
    return pull.mergeable === false
      ? `PR ${pr} has merge conflicts, so GitHub has no merge commit to build; rebase it first`
      : `PR ${pr} has no merge commit yet (GitHub is still computing it); try again in a minute`;
  }
  return undefined;
}

export const short = (sha: string): string => sha.slice(0, 7);

export interface ListedRun {
  readonly databaseId: number;
  readonly createdAt: string;
  readonly displayTitle: string;
  readonly url: string;
}

/**
 * The app run dispatched for this PR: created since `startedMs` AND titled exactly `try PR <n>` (the workflow's `run-name`).
 * No other run is ever taken, so two leads dispatching at once each wait on their own; the newest match wins.
 */
export function findAppRun(listed: readonly ListedRun[], pr: number, startedMs: number): ListedRun | undefined {
  return listed
    .filter(item => item.displayTitle === appRunTitle(pr) && Date.parse(item.createdAt) >= startedMs)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
}

// ─── environments ────────────────────────────────────────────────────────────────────────────────────────────────

/** The one PATH every unit, build and `fy` call gets. The user manager's own PATH holds none of tmux, claude, codex or git. */
export const cleanPath = (bin: string | undefined, home: string): string =>
  [
    ...(bin === undefined ? [] : [bin]),
    `${home}/.nix-profile/bin`,
    '/nix/var/nix/profiles/default/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ].join(':');

/** The names a unit's environment holds, and ONLY these. */
export const UNIT_ENV_NAMES = ['HOME', 'LANG', 'PATH', 'FY_HOME', 'FY_PORT'] as const;

export interface SlotPaths {
  readonly userHome: string;
  readonly root: string;
  readonly slot: number;
}

/** The daemon unit's environment: exactly five names, nothing from the caller. */
export function unitEnv(paths: SlotPaths): Readonly<Record<(typeof UNIT_ENV_NAMES)[number], string>> {
  return {
    HOME: paths.userHome,
    LANG: 'C.UTF-8',
    PATH: cleanPath(slotBin(paths.root, paths.slot), paths.userHome),
    FY_HOME: slotHome(paths.root, paths.slot),
    FY_PORT: String(slotPort(paths.slot)),
  };
}

/**
 * The environment of EVERY `fy` call at an instance. No credential name is here, so the admin plan applies; FY_URL pins the
 * address, so a down daemon is an error and not a stray `fyd` outside the unit's cap.
 */
export function helperEnv(paths: SlotPaths): Readonly<Record<string, string>> {
  const unit = unitEnv(paths);
  return {
    HOME: unit.HOME,
    LANG: unit.LANG,
    PATH: unit.PATH,
    FY_HOME: unit.FY_HOME,
    FY_URL: slotUrl(paths.slot),
  };
}

/** The compile's environment: PR code runs under it, so it holds the build's own two settings and no name of the caller's. */
export function buildEnv(paths: SlotPaths, pr: number, toolDirs: readonly string[]): Readonly<Record<string, string>> {
  return {
    HOME: paths.userHome,
    LANG: 'C.UTF-8',
    PATH: [...toolDirs, cleanPath(undefined, paths.userHome)].join(':'),
    FY_HOSTED_APP_ORIGIN: appOrigin(pr),
    COMPILE_TARGETS: BUILD_TARGET,
  };
}

/** Names a unit environment must never carry: the caller's login, session and credential. */
export const FORBIDDEN_ENV_NAMES = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'FY_SESSION_TOKEN',
  'FY_TOKEN',
  'FY_CREDENTIAL',
  'FY_URL',
] as const;

/** `systemctl --user show -p Environment` → the names it holds (values are never needed). */
export function environmentNames(showLine: string): readonly string[] {
  const text = showLine.trim().replace(/^Environment=/u, '');
  if (text === '') return [];
  // A value with a space is quoted; our values have none, so splitting on spaces is exact for what we start.
  return text
    .split(/\s+/u)
    .map(pair => pair.split('=')[0] ?? '')
    .filter(name => name !== '');
}

/** The sentence when a unit's environment is not exactly the five names; `undefined` when it is. */
export function unitEnvProblem(names: readonly string[]): string | undefined {
  const forbidden = names.filter(name => (FORBIDDEN_ENV_NAMES as readonly string[]).includes(name));
  if (forbidden.length > 0) return `the unit's environment holds ${forbidden.join(', ')}`;
  const expected = [...UNIT_ENV_NAMES].sort().join(',');
  const actual = [...names].sort().join(',');
  return actual === expected ? undefined : `the unit's environment is ${actual}, not ${expected}`;
}

/** `systemd-run --user` arguments that start the daemon unit. `--setenv` carries the five names and nothing else. */
export function daemonUnitArgs(paths: SlotPaths): readonly string[] {
  const env = unitEnv(paths);
  return [
    '--user',
    `--unit=${unitName(paths.slot)}`,
    `--slice=${SLICE}`,
    ...Object.entries(UNIT_PROPERTIES).map(([key, value]) => `-p${key}=${value}`),
    '-pRestart=no',
    ...UNIT_ENV_NAMES.map(name => `--setenv=${name}=${env[name]}`),
    `${slotBin(paths.root, paths.slot)}/fyd`,
  ];
}

/** `systemd-run --user` arguments that run the compile as a capped, waited-for unit. */
export function buildUnitArgs(
  paths: SlotPaths,
  pr: number,
  tree: string,
  toolDirs: readonly string[],
): readonly string[] {
  const env = buildEnv(paths, pr, toolDirs);
  return [
    '--user',
    '--wait',
    '--pipe',
    '--collect',
    '--quiet',
    `--unit=${buildUnitName(paths.slot)}`,
    `--slice=${SLICE}`,
    ...Object.entries(BUILD_PROPERTIES).map(([key, value]) => `-p${key}=${value}`),
    `--working-directory=${tree}`,
    ...Object.entries(env).map(([name, value]) => `--setenv=${name}=${value}`),
    'bash',
    'scripts/release/compile.sh',
  ];
}

/** The slice unit file. Its numbers come from `SLICE_PROPERTIES`, so the proof reads the same values it wrote. */
export const sliceUnitText = (): string =>
  [
    '[Unit]',
    'Description=Ferretry 5.0 test instances (fy-try): below the daemon and every agent for CPU, one memory cap for all',
    '',
    '[Slice]',
    ...Object.entries(SLICE_PROPERTIES).map(([key, value]) => `${key}=${value}`),
    '',
  ].join('\n');

// ─── the personal-login proof ────────────────────────────────────────────────────────────────────────────────────

export type AccountProblem = 'unreadable' | 'not-allowed' | 'liftoff-address' | 'liftoff-organization';

export interface AccountFacts {
  readonly email: string | undefined;
  readonly organization?: string | undefined;
}

/** The allowlist file → lowercase addresses. Never printed; only compared. */
export const parseAllowedAccounts = (text: string): ReadonlySet<string> =>
  new Set(
    text
      .split('\n')
      .map(line => line.trim().toLowerCase())
      .filter(line => line !== '' && !line.startsWith('#')),
  );

/** The problem, by CODE only: the address itself is never part of any sentence. */
export function accountProblem(facts: AccountFacts, allowed: ReadonlySet<string>): AccountProblem | undefined {
  const email = facts.email?.trim().toLowerCase();
  if (email === undefined || email === '') return 'unreadable';
  if (email.endsWith('@liftoff.ai')) return 'liftoff-address';
  if ((facts.organization ?? '').toLowerCase().includes('liftoff')) return 'liftoff-organization';
  if (!allowed.has(email)) return 'not-allowed';
  return undefined;
}

export const ACCOUNT_PROBLEM_SENTENCE: Readonly<Record<AccountProblem, string>> = {
  unreadable: 'the account could not be read',
  'not-allowed': 'the account is not a line of ~/.fy-try/allowed-accounts',
  'liftoff-address': 'the account is a @liftoff.ai address',
  'liftoff-organization': 'the account belongs to an organization named liftoff',
};

/** `~/.claude.json` → the signed-in account. */
export function claudeAccount(json: unknown): AccountFacts {
  const account = (json as { oauthAccount?: { emailAddress?: unknown; organizationName?: unknown } } | null)
    ?.oauthAccount;
  return {
    email: typeof account?.emailAddress === 'string' ? account.emailAddress : undefined,
    organization: typeof account?.organizationName === 'string' ? account.organizationName : undefined,
  };
}

/** `~/.codex/auth.json` → the `email` claim of its `id_token`. Reads that claim and nothing else. */
export function codexAccount(json: unknown): AccountFacts {
  const token = (json as { tokens?: { id_token?: unknown } } | null)?.tokens?.id_token;
  if (typeof token !== 'string') return { email: undefined };
  const payload = token.split('.')[1];
  if (payload === undefined) return { email: undefined };
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { email?: unknown };
    return { email: typeof claims.email === 'string' ? claims.email : undefined };
  } catch {
    return { email: undefined };
  }
}

export interface LinkedRuntime {
  readonly name: string;
  /** Whether a ferret can start on it now (`launch.available`). */
  readonly launchable: boolean;
  readonly harness: string;
  readonly loginId: string;
  readonly store: string;
}

/** `fy runtime ls --json` → each runtime's name, harness and the login it uses. */
export function parseRuntimes(value: unknown): readonly LinkedRuntime[] {
  const runtimes = (value as { runtimes?: unknown } | null)?.runtimes;
  if (!Array.isArray(runtimes)) return [];
  const out: LinkedRuntime[] = [];
  for (const item of runtimes as Record<string, unknown>[]) {
    const credential = item.credential as { id?: unknown; store?: unknown } | undefined;
    if (typeof item.name !== 'string' || typeof item.harness !== 'string') continue;
    if (typeof credential?.id !== 'string' || typeof credential.store !== 'string') continue;
    out.push({
      name: item.name,
      harness: item.harness,
      loginId: credential.id,
      store: credential.store,
      launchable: (item.launch as { available?: unknown } | undefined)?.available === true,
    });
  }
  return out;
}

/**
 * Whether a login file says only "this harness, kept in the host's own folder": no `home`, `path` or variable that could
 * point it at another login. With the daemon's environment proven free of CLAUDE_CONFIG_DIR / CODEX_HOME, such a login is
 * the harness's own default folder under HOME: `~/.claude` / `~/.codex`.
 */
export function loginIsPlainHost(yamlText: string): boolean {
  const keys = yamlText
    .split('\n')
    .filter(line => line.trim() !== '' && !line.trimStart().startsWith('#'))
    .map(line => (/^([A-Za-z_][\w-]*):\s*(.*)$/u.exec(line) ?? [])[1]);
  if (keys.some(key => key === undefined)) return false;
  const set = new Set(keys);
  return (
    set.size === keys.length &&
    keys.every(key => key === 'harness' || key === 'store') &&
    /^store:\s*host\s*$/mu.test(yamlText)
  );
}

/** The home each harness's default sign-in lives in, under the user's HOME. */
export const hostCredentialHome = (harness: string, userHome: string): string | undefined =>
  harness === 'claude-code' ? `${userHome}/.claude` : harness === 'codex' ? `${userHome}/.codex` : undefined;

// ─── what the daemon says ────────────────────────────────────────────────────────────────────────────────────────

/** `fy daemon status --json` → whether it serves. */
export const daemonServes = (value: unknown): boolean => {
  const status = value as { running?: unknown; reachability?: unknown } | null;
  return status?.running === true && status.reachability === 'serving';
};

/** `fy config status --json` → the home it reports (the config folder's parent). */
export function reportedHome(value: unknown): string | undefined {
  const directory = (value as { directory?: unknown } | null)?.directory;
  if (typeof directory !== 'string' || !directory.endsWith('/config')) return undefined;
  return directory.slice(0, -'/config'.length);
}

/** `fy config status --json` → the files in effect with their state, so the caller can prove the two seeds. */
export function configStates(value: unknown): Readonly<Record<string, string>> {
  const files = (value as { files?: unknown } | null)?.files;
  const out: Record<string, string> = {};
  if (!Array.isArray(files)) return out;
  for (const file of files as { path?: unknown; state?: unknown }[]) {
    if (typeof file.path === 'string' && typeof file.state === 'string') out[file.path] = file.state;
  }
  return out;
}

export const gateYaml = (): string =>
  [
    'security:',
    '  unlockOnOpen: false',
    '  unlockValidityHours: 8',
    '  stepUpOnActions: false',
    '  stepUpWindowMinutes: 15',
    '  deviceKeyRotationDays: 30',
    '  idleExpiryDays: 1',
    '',
  ].join('\n');

export const limitsYaml = (): string => 'enabled: false\n';

/** `fy runtime link --json` → whether the change really ran. */
export const linkExecuted = (value: unknown): boolean =>
  (value as { outcome?: { outcome?: unknown } } | null)?.outcome?.outcome === 'executed';

// ─── the pairing loop ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether a minted offer is one another device can redeem. `fy pair` names the rendezvous it found ("the rendezvous at
 * https://…") only when the daemon has discovered the hosted relay; with none it says the link works on this machine only.
 */
export const relayDiscovered = (pairOutput: string): boolean => /the rendezvous at https:\/\/\S+/u.test(pairOutput);

/** Clear the screen and the terminal's own scrollback. */
export const CLEAR_SCREEN = '\u001b[H\u001b[2J\u001b[3J';

export const pairHeader = (pr: number, title: string, sha: string | undefined): string =>
  [`PR ${pr} · ${printable(title)}`, `built from ${sha === undefined ? 'unknown' : short(sha)}`, appLink(pr), ''].join(
    '\n',
  );

export const pairFallbackLine = (pr: number): string =>
  `If the link opens the app but does not pair: long-press it, Copy, open ${pairFallbackLink(pr)} and paste.`;

export const pairedSentence = (pr: number): string => `Paired. Next time just open ${appLink(pr)}`;

// ─── status ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const rebuildVerdict = (built: string | undefined, current: string | undefined): string => {
  if (built === undefined) return 'not built yet';
  if (current === undefined) return `built ${short(built)} (PR's current commit unknown)`;
  return built === current
    ? `built ${short(built)} (current)`
    : `built ${short(built)}, PR is at ${short(current)}: rebuild needed`;
};

export const formatKiB = (kib: number): string =>
  kib >= 1024 * 1024 ? `${(kib / 1024 / 1024).toFixed(2)} GiB` : `${Math.round(kib / 1024)} MiB`;

/** The pids below the given roots, by parent links (`ps -eo pid=,ppid=,rss=` rows). Returns the roots too. */
export function descendantsRss(
  rows: readonly { pid: number; ppid: number; rssKiB: number }[],
  roots: readonly number[],
): number {
  const children = new Map<number, number[]>();
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row.pid]);
  const rss = new Map(rows.map(row => [row.pid, row.rssKiB]));
  const seen = new Set<number>();
  const stack = [...roots];
  let total = 0;
  while (stack.length > 0) {
    const pid = stack.pop();
    if (pid === undefined || seen.has(pid)) continue;
    seen.add(pid);
    total += rss.get(pid) ?? 0;
    stack.push(...(children.get(pid) ?? []));
  }
  return total;
}

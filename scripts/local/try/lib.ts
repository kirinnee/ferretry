/**
 * The pure parts of `fy-try`: which slot a PR gets, what every container is started with, which accounts may be shared, and
 * how the daemon's answers are read. Nothing here touches the disk, the network or a process: `fy-try.ts` does that, and
 * hands what it read to these functions, so each rule below is tested without a daemon or a container.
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
export const BUILD_TARGET = 'linux-x64-baseline';
/** A pairing loop gives up after this long. */
export const PAIR_LOOP_LIMIT_MS = 30 * 60 * 1000;

// ─── names, ports, origins ───────────────────────────────────────────────────────────────────────────────────────

export const slotNumbers = (): readonly number[] => Array.from({ length: MAX_SLOTS }, (_, slot) => slot);
export const slotPort = (slot: number): number => BASE_PORT + slot;
export const slotRoot = (root: string, slot: number): string => `${root}/${slot}`;
/** The daemon's home. It is a folder of its own INSIDE the slot, because a daemon refuses a home that holds other files. */
export const slotHome = (root: string, slot: number): string => `${slotRoot(root, slot)}/home`;
export const slotBin = (root: string, slot: number): string => `${slotRoot(root, slot)}/bin`;
/** Where a rebuild is made and checked while the old `bin/` still runs, and where the old one waits during the swap. */
export const slotBinNew = (root: string, slot: number): string => `${slotBin(root, slot)}.new`;
export const slotBinOld = (root: string, slot: number): string => `${slotBin(root, slot)}.old`;
export const slotUrl = (slot: number): string => `http://127.0.0.1:${slotPort(slot)}`;
/** The hosted app of one PR: the bare link, no secret in it. */
export const appOrigin = (pr: number): string => `https://try-pr-${pr}.ferretry-try.pages.dev`;
export const appLink = (pr: number): string => `${appOrigin(pr)}/`;
export const pairFallbackLink = (pr: number): string => `${appOrigin(pr)}/pair`;
export const buildTree = (root: string, pr: number): string => `${root}/build/pr-${pr}`;
/** The trusted checkout of the base branch: the only place direnv and nix are ever run, never on a PR's tree. */
export const baseTree = (root: string): string => `${root}/base`;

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
  /** Which logins the container was started with. A record from before this field mounted the owner's real ones. */
  readonly logins?: LoginMode;
}

/** `try`: the dedicated try logins (the default). `real`: the owner's own homes (`--real-logins`, per PR, on request only). */
export type LoginMode = 'try' | 'real';
export const isLoginMode = (value: unknown): value is LoginMode => value === 'try' || value === 'real';
/** What a slot record says; a record without the field predates try logins, so its container holds the real ones. */
export const slotLogins = (logins: LoginMode | undefined): LoginMode => logins ?? 'real';
export const loginsLabel = (mode: LoginMode): string => (mode === 'try' ? 'logins: try' : "logins: REAL (owner's)");
/** What `status` shows for a slot record: a record without the field is shown as the owner's, but it never causes a real mount. */
export const slotLoginsLabel = (logins: LoginMode | undefined): string =>
  logins === undefined ? "logins: REAL (owner's, legacy)" : loginsLabel(logins);
/**
 * The mode a failed rebuild restarts the OLD container with. It is decided by THIS call's flag alone: the old container is put
 * back with the owner's real homes only when this call passed `--real-logins` AND the old one held them. A record without the
 * field (a legacy slot) or one recorded `real` never causes a real mount by itself, so a no-flag rebuild rolls back to try logins.
 */
export const rollbackLogins = (thisCall: LoginMode, old: LoginMode | undefined): LoginMode =>
  thisCall === 'real' && old !== 'try' ? 'real' : 'try';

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
    const { pr, slot, sha, created, appRunId, logins } = item ?? {};
    if (typeof pr !== 'number' || typeof slot !== 'number' || typeof created !== 'string') continue;
    if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_SLOTS) continue;
    records.push({
      pr,
      slot,
      created,
      ...(typeof sha === 'string' ? { sha } : {}),
      ...(typeof appRunId === 'number' ? { appRunId } : {}),
      ...(isLoginMode(logins) ? { logins } : {}),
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

// ─── the container ───────────────────────────────────────────────────────────────────────────────────────────────

/** The one local image every instance and every build runs in (see `Dockerfile`). Never pulled: built here, nothing secret in it. */
export const IMAGE = 'fy-try-base';
/**
 * The named volume that keeps bun's download cache between builds of ONE PR (the build's own home is thrown away). One per
 * PR, so a build can never plant packages that another PR's build then uses; `down` removes it, by this exact name.
 */
export const bunCacheVolume = (pr: number): string => `fy-try-bun-cache-${pr}`;
export const isBunCacheVolumeName = (name: string): boolean => /^fy-try-bun-cache-[1-9][0-9]{0,8}$/u.test(name);
/** The host's nix store, the ONLY part of `/nix` a container sees: `/nix/var` holds the nix-daemon socket (see `exposesNixVar`). */
export const NIX_STORE = '/nix/store';
/** Where the pieces appear INSIDE a container. */
export const IN_BIN = '/fy/bin';
/**
 * The daemon's home INSIDE the container is the default home (`~/.ferretry`), not a path of its own: a ferret's `fy` is
 * given no `FY_HOME`, `FY_URL` or `FY_PORT`, so it finds its daemon through the default home's run record. At any other
 * path it dials port 7457 and is refused (measured). It is still short enough for the daemon's socket-path limit.
 */
export const inHome = (userHome: string): string => `${userHome}/.ferretry`;
export const IN_SRC = '/src';
export const IN_CACHE = '/cache';
/** The uid:gid of the user, and of every process in a container. */
export const CONTAINER_USER = '1000:1000';
/** What a container may use, instance and build alike. The cap is the container's own, so no systemd is needed. */
export const CONTAINER_LIMITS = { memory: '8g', memorySwap: '8g', pidsLimit: 4096, cpuShares: 256 } as const;

/** The two container names this tool may ever act on. Anything else is refused before a docker command is built. */
export const containerName = (slot: number): string => `fy-try-${slot}`;
export const buildContainerName = (slot: number): string => `fy-try-build-${slot}`;
export const isTryContainerName = (name: string): boolean =>
  new RegExp(`^fy-try-(build-)?[0-${MAX_SLOTS - 1}]$`, 'u').test(name);

export interface SlotPaths {
  readonly userHome: string;
  readonly root: string;
  readonly slot: number;
}

export interface Mount {
  readonly src: string;
  readonly dst: string;
  readonly readOnly: boolean;
}

export const mountKey = (mount: Mount): string => `${mount.src} -> ${mount.dst} ${mount.readOnly ? 'ro' : 'rw'}`;
/** `--mount` is a comma-separated list of `key=value`: a comma or an equals sign in a path could add a key of its own. */
export const mountSyntaxProblem = (mount: Mount): string | undefined =>
  /[,=\n\0]/u.test(mount.src) || /[,=\n\0]/u.test(mount.dst)
    ? `a mount path holds a comma, an equals sign or a line break (${JSON.stringify(mount.src)} -> ${JSON.stringify(mount.dst)})`
    : undefined;

const mountArg = (mount: Mount): string => {
  const problem = mountSyntaxProblem(mount);
  if (problem !== undefined) throw new Error(problem);
  return `type=bind,src=${mount.src},dst=${mount.dst}${mount.readOnly ? ',readonly' : ''}`;
};

/**
 * Whether a mount shows a container `/nix/var` (where the nix-daemon's socket is: a read-only mount does not stop a
 * `connect()`, and the daemon treats this user as trusted), or `/nix` or `/` themselves, which contain it.
 */
export const exposesNixVar = (mount: Mount): boolean =>
  [mount.src, mount.dst].some(path => {
    const clean = path.replace(/\/+$/u, '') || '/';
    return clean === '/' || clean === '/nix' || clean === '/nix/var' || clean.startsWith('/nix/var/');
  });

/** The passwd home of a uid in `/etc/passwd` text; `undefined` when the uid has no line. */
export function passwdHome(passwd: string, uid: number): string | undefined {
  for (const line of passwd.split('\n')) {
    const fields = line.split(':');
    if (fields.length >= 6 && fields[2] === String(uid)) return fields[5];
  }
  return undefined;
}

/** Why this process's home is not one to run containers from, as a sentence; `undefined` when it is uid 1000's own. */
export function homeProblem(home: string, passwd: string): string | undefined {
  const own = passwdHome(passwd, 1000);
  if (own === undefined) return 'uid 1000 has no line in /etc/passwd';
  return home === own
    ? undefined
    : `HOME is not uid 1000's home (${own}); refusing to build mounts from a steered HOME`;
}

/** Whether a built file may be copied into a slot: a plain file, one name, not a link. `facts` come from `lstat`/`fstat`. */
export function builtFileProblem(
  facts: { readonly regular: boolean; readonly symlink: boolean; readonly nlink: number },
  name: string,
): string | undefined {
  if (facts.symlink) return `the compile left ${name} as a symbolic link; refusing to copy through it`;
  if (!facts.regular) return `the compile left ${name} as something other than a regular file; refusing to copy it`;
  if (facts.nlink !== 1) return `the compile left ${name} with ${facts.nlink} hard links; refusing to copy it`;
  return undefined;
}

/** `pair` prints a live pairing code: only to a person's terminal, never to a pipe or a file. */
export const pairTerminalProblem = (stdinTty: boolean, stdoutTty: boolean): string | undefined =>
  stdinTty && stdoutTty
    ? undefined
    : "pair shows a live pairing code, so it needs a terminal on both input and output; run this in the owner's terminal";

// ─── the try logins ──────────────────────────────────────────────────────────────────────────────────────────────

/** Dedicated logins, shared by every try instance and used by nothing else. `logins/claude` is a HOME, `logins/codex` a CODEX_HOME. */
export const loginsRoot = (root: string): string => `${root}/logins`;
export const tryClaudeHome = (root: string): string => `${loginsRoot(root)}/claude`;
export const tryClaudeDir = (root: string): string => `${tryClaudeHome(root)}/.claude`;
export const tryClaudeJson = (root: string): string => `${tryClaudeHome(root)}/.claude.json`;
export const tryCodexHome = (root: string): string => `${loginsRoot(root)}/codex`;
export const tryCodexAuth = (root: string): string => `${tryCodexHome(root)}/auth.json`;
/** Where a sign-in happens: a fresh folder each time, under here. No container ever mounts it. */
export const stagingRoot = (root: string): string => `${root}/staging`;
/** One credential file a login leaves behind: where the harness wrote it in the staging home, and where it is placed. */
export interface CredentialFile {
  readonly from: string;
  readonly toDir: string;
  readonly name: string;
}
/**
 * The ONLY files of a sign-in that are placed into the try login; nothing else the harness wrote (config, hooks, `.env`) is
 * copied. Claude Code 2.1.327 on Linux stores its sign-in in `<config>/.credentials.json` (plain text; the config folder is
 * `~/.claude`) and the account in `~/.claude.json`; Codex stores everything in `$CODEX_HOME/auth.json`. The account file
 * comes last: it is what reads as "signed in", so it is only there once the credential is.
 */
export function credentialFiles(harness: LoginHarness, stagingHome: string, root: string): readonly CredentialFile[] {
  return harness === 'claude'
    ? [
        { from: `${stagingHome}/.claude/.credentials.json`, toDir: tryClaudeDir(root), name: '.credentials.json' },
        { from: `${stagingHome}/.claude.json`, toDir: tryClaudeHome(root), name: '.claude.json' },
      ]
    : [{ from: `${stagingHome}/codex/auth.json`, toDir: tryCodexHome(root), name: 'auth.json' }];
}
/** The sentence for a try-login file that is a link, a FIFO or anything but a plain file: it is never read. */
export const tamperedText = (path: string): string =>
  `tampered: ${path}; delete the try-login folder and sign in again`;
/** The sentence for a plain file over its cap: it is never read, and it is not called tampered. */
export const tooLargeText = (path: string): string => `too large: ${path}; it was not read`;

/**
 * Before a container starts: each try-login mount source must be exactly its expected path with no link in any folder of
 * it (`realpath` equals the path). `realpath` is passed in so this stays pure.
 */
export function mountSourceProblems(
  mounts: readonly Mount[],
  root: string,
  realpath: (path: string) => string | undefined,
): readonly string[] {
  const under = `${loginsRoot(root)}/`;
  const problems: string[] = [];
  for (const mount of mounts.filter(item => item.src.startsWith(under))) {
    const real = realpath(mount.src);
    if (real !== mount.src)
      problems.push(
        real === undefined
          ? `${mount.src} does not exist`
          : `${mount.src} is not where it should be: it resolves elsewhere (a link in its path); refusing to mount it`,
      );
  }
  return problems;
}

/** The folders that must exist (0700) before a login or a mount; parents first. */
export const tryLoginDirs = (root: string): readonly string[] => [
  loginsRoot(root),
  tryClaudeHome(root),
  tryClaudeDir(root),
  tryCodexHome(root),
];

/** The owner's own homes: what a try container must never mount, or mount anything under (default mode). */
export const realLoginPaths = (userHome: string): readonly string[] => [
  `${userHome}/.claude`,
  `${userHome}/.codex`,
  `${userHome}/.claude.json`,
];

const stripSlashes = (path: string): string => path.replace(/\/+$/u, '') || '/';

/** Whether a mount source IS one of the owner's real homes, lies under one, or is a folder that contains them (his home, `/`). */
export function touchesRealLogins(src: string, userHome: string): boolean {
  const clean = stripSlashes(src);
  const home = stripSlashes(userHome);
  return (
    clean === '/' ||
    clean === home ||
    home.startsWith(`${clean}/`) ||
    realLoginPaths(userHome).some(real => clean === real || clean.startsWith(`${real}/`))
  );
}

/**
 * The ONLY paths an instance sees. Of the user's home it gets NOTHING: not `~/.ssh`, not the owner's logins, not `~/.fy-try` (the
 * allowlist lives there), not the other slots. `/nix/store` is read-only (never `/nix`: its `var/` holds the nix-daemon
 * socket); the slot's binaries are read-only; the instance's own home is the one place it writes besides the logins.
 * The logins are the dedicated try ones (`logins: 'try'`, the default); `'real'` (`--real-logins`) mounts the owner's own.
 */
export function instanceMounts(paths: SlotPaths, logins: LoginMode = 'try'): readonly Mount[] {
  const base: readonly Mount[] = [
    { src: NIX_STORE, dst: NIX_STORE, readOnly: true },
    { src: slotBin(paths.root, paths.slot), dst: IN_BIN, readOnly: true },
    { src: slotHome(paths.root, paths.slot), dst: inHome(paths.userHome), readOnly: false },
  ];
  const home = paths.userHome;
  // The destinations are the same in both modes, so the in-container import of `store: host` does not change.
  return logins === 'real'
    ? [
        ...base,
        { src: `${home}/.claude`, dst: `${home}/.claude`, readOnly: false },
        { src: `${home}/.codex`, dst: `${home}/.codex`, readOnly: false },
        // A single file: Claude Code's atomic rename onto it fails with EBUSY, and it then writes in place (measured).
        { src: `${home}/.claude.json`, dst: `${home}/.claude.json`, readOnly: false },
      ]
    : [
        ...base,
        { src: tryClaudeDir(paths.root), dst: `${home}/.claude`, readOnly: false },
        { src: tryCodexHome(paths.root), dst: `${home}/.codex`, readOnly: false },
        { src: tryClaudeJson(paths.root), dst: `${home}/.claude.json`, readOnly: false },
      ];
}

/** The build's mounts: the toolchain, the one PR tree, bun's cache. No login, no home, no allowlist. */
export function buildMounts(tree: string): readonly Mount[] {
  return [
    { src: NIX_STORE, dst: NIX_STORE, readOnly: true },
    { src: tree, dst: IN_SRC, readOnly: false },
  ];
}

/** The names a container's environment holds, and ONLY these (the image adds none of its own beyond PATH, which is replaced). */
export const INSTANCE_ENV_NAMES = ['HOME', 'LANG', 'PATH', 'FY_HOME', 'FY_PORT', 'FY_TRY_SLOT'] as const;

/**
 * The daemon container's environment: six names, nothing from the caller. `FY_TRY_SLOT` is the one a TRY build of the daemon
 * requires before it will boot (`tryBootRefusal`): inside the container `FY_HOME` is the ordinary `~/.ferretry`, so the slot is the
 * fact that says "this is a fy-try instance". `profileBin` is the host's nix profile `bin`
 * resolved on the HOST (`readlink -f ~/.nix-profile`), since the home symlink itself is not mounted.
 */
export function instanceEnv(
  paths: SlotPaths,
  profileBin: string,
): Readonly<Record<(typeof INSTANCE_ENV_NAMES)[number], string>> {
  return {
    HOME: paths.userHome,
    LANG: 'C.UTF-8',
    PATH: `${IN_BIN}:${profileBin}:/usr/bin:/bin`,
    FY_HOME: inHome(paths.userHome),
    FY_PORT: String(slotPort(paths.slot)),
    FY_TRY_SLOT: String(paths.slot),
  };
}

/** Flags no container of this tool may ever carry. Tests assert none of them is in any argv builder's output. */
export const FORBIDDEN_DOCKER_FLAGS = [
  '--privileged',
  '--network=host',
  '--net=host',
  '--pid=host',
  '--ipc=host',
  '--userns=host',
  '--cap-add',
  '--security-opt',
  '--device',
  '-p',
  '--publish',
  '-P',
  '--publish-all',
  '--volumes-from',
  '--env-file',
] as const;

const commonFlags = (name: string, mode: 'daemon' | 'build'): readonly string[] => [
  'run',
  ...(mode === 'daemon' ? ['--detach'] : ['--rm']),
  `--name=${name}`,
  '--init',
  `--user=${CONTAINER_USER}`,
  '--restart=no',
  '--network=bridge',
  `--memory=${CONTAINER_LIMITS.memory}`,
  `--memory-swap=${CONTAINER_LIMITS.memorySwap}`,
  `--pids-limit=${CONTAINER_LIMITS.pidsLimit}`,
  `--cpu-shares=${CONTAINER_LIMITS.cpuShares}`,
];

const envFlags = (env: Readonly<Record<string, string>>): readonly string[] =>
  Object.entries(env).map(([name, value]) => `--env=${name}=${value}`);

/** `docker run` arguments that start the daemon container. */
export function instanceRunArgs(paths: SlotPaths, profileBin: string, logins: LoginMode = 'try'): readonly string[] {
  return [
    ...commonFlags(containerName(paths.slot), 'daemon'),
    ...instanceMounts(paths, logins).map(mount => `--mount=${mountArg(mount)}`),
    ...envFlags(instanceEnv(paths, profileBin)),
    IMAGE,
    `${IN_BIN}/fyd`,
  ];
}

/**
 * `docker exec` arguments for one `fy` call at an instance. The container's own environment is the whole environment;
 * `FY_URL` pins the address, so a down daemon is an error and never a daemon started by `fy` itself.
 */
export function execFyArgs(
  slot: number,
  args: readonly string[],
  terminal: { stdin: boolean; tty: boolean },
): readonly string[] {
  return [
    'exec',
    ...(terminal.stdin ? ['--interactive'] : []),
    ...(terminal.tty ? ['--tty'] : []),
    `--env=FY_URL=${slotUrl(slot)}`,
    containerName(slot),
    `${IN_BIN}/fy`,
    ...args,
  ];
}

/** The compile's environment: PR code runs under it, so it holds the build's own settings and no name of the caller's. */
export function buildEnv(
  pr: number,
  toolDirs: readonly string[],
  buildTime: string,
  tryBuild = false,
): Readonly<Record<string, string>> {
  return {
    HOME: '/tmp/home',
    LANG: 'C.UTF-8',
    PATH: [...toolDirs, '/usr/bin', '/bin'].join(':'),
    FY_HOSTED_APP_ORIGIN: appOrigin(pr),
    // THE TRY SWITCH, set here and in `pwa-pages-try.yaml` and nowhere else (`scripts/validate/try-instance.sh`): a daemon built
    // with it mints two-hour pairing codes, asks no passkey and boots only in a fy-try container. EVERY fy-try build is a try build,
    // real logins or not (owner order, 2026-12-11); a release build can never carry it.
    ...(tryBuild ? { FY_TRY_INSTANCE: '1' } : {}),
    COMPILE_TARGETS: BUILD_TARGET,
    // The tree is an export, not a checkout: `scripts/ci/setup.sh` would ask git for a toplevel. `compile.sh` installs itself.
    FY_CI_SETUP_DONE: '1',
    // The export has no git history: the build stamp is the merge commit's own time (scripts/ci/build-time.sh), read on the host.
    FY_BUILD_TIME: buildTime,
    BUN_INSTALL_CACHE_DIR: IN_CACHE,
  };
}

/** `docker run` arguments that run the compile of one PR tree in a throwaway container. */
export function buildRunArgs(
  slot: number,
  pr: number,
  tree: string,
  toolDirs: readonly string[],
  buildTime: string,
  tryBuild = false,
): readonly string[] {
  return [
    ...commonFlags(buildContainerName(slot), 'build'),
    `--workdir=${IN_SRC}`,
    ...buildMounts(tree).map(mount => `--mount=${mountArg(mount)}`),
    `--mount=type=volume,src=${bunCacheVolume(pr)},dst=${IN_CACHE}`,
    ...envFlags(buildEnv(pr, toolDirs, buildTime, tryBuild)),
    IMAGE,
    'bash',
    '-c',
    'mkdir -p "$HOME" && exec bash scripts/release/compile.sh',
  ];
}

/** The `/nix/store` entries of a PATH, in order, once each: the toolchain the base checkout's dev shell pins. */
export function nixStoreDirs(pathText: string): readonly string[] {
  return [
    ...new Set(
      pathText
        .trim()
        .split(':')
        .filter(dir => /^\/nix\/store\/[^/]+(\/.*)?$/u.test(dir)),
    ),
  ];
}

/** Names a daemon container's environment must never carry: the caller's login, session and credential. */
export const FORBIDDEN_ENV_NAMES = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'FY_SESSION_TOKEN',
  'FY_TOKEN',
  'FY_CREDENTIAL',
  'FY_URL',
] as const;

/** The sentence when a container's environment is not exactly the six names; `undefined` when it is. */
export function envProblem(names: readonly string[]): string | undefined {
  const forbidden = names.filter(name => (FORBIDDEN_ENV_NAMES as readonly string[]).includes(name));
  if (forbidden.length > 0) return `the container's environment holds ${forbidden.join(', ')}`;
  const expected = [...INSTANCE_ENV_NAMES].sort().join(',');
  const actual = [...names].sort().join(',');
  return actual === expected ? undefined : `the container's environment is ${actual}, not ${expected}`;
}

/** `docker inspect` JSON `Config.Env` entries (`NAME=value`) → the names (values are never needed). */
export const envNames = (entries: readonly string[]): readonly string[] =>
  entries.map(entry => entry.split('=')[0] ?? '').filter(name => name !== '');

/** `/proc/<pid>/environ` text → the names. */
export const environNames = (environ: string): readonly string[] => envNames(environ.split('\0'));

export interface ContainerFacts {
  readonly running: boolean;
  readonly privileged: boolean;
  readonly network: string;
  readonly ports: readonly string[];
  readonly capAdd: readonly string[];
  readonly securityOpt: readonly string[];
  readonly devices: number;
  readonly init: boolean;
  readonly user: string;
  readonly restart: string;
  readonly memory: number;
  readonly memorySwap: number;
  readonly pidsLimit: number;
  readonly cpuShares: number;
  readonly mounts: readonly Mount[];
  readonly env: readonly string[];
}

/** `docker inspect <name>` JSON → the facts the checks read. `undefined` when it is not one container's description. */
export function parseInspect(value: unknown): ContainerFacts | undefined {
  const one = (Array.isArray(value) ? value[0] : undefined) as
    | {
        State?: { Running?: unknown };
        Config?: { User?: unknown; Env?: unknown };
        HostConfig?: Record<string, unknown>;
        Mounts?: { Type?: unknown; Source?: unknown; Destination?: unknown; RW?: unknown }[];
      }
    | undefined;
  const host = one?.HostConfig;
  if (one === undefined || host === undefined || !Array.isArray(one.Mounts)) return undefined;
  const list = (item: unknown): readonly string[] =>
    Array.isArray(item) ? item.filter((entry): entry is string => typeof entry === 'string') : [];
  const num = (item: unknown): number => (typeof item === 'number' ? item : -1);
  const bindings = host.PortBindings;
  const ports =
    bindings !== null && typeof bindings === 'object' ? Object.keys(bindings as Record<string, unknown>) : [];
  const mounts: Mount[] = [];
  for (const item of one.Mounts) {
    if (typeof item.Source !== 'string' || typeof item.Destination !== 'string') return undefined;
    mounts.push({ src: item.Source, dst: item.Destination, readOnly: item.RW === false });
  }
  return {
    running: one.State?.Running === true,
    privileged: host.Privileged === true,
    network: typeof host.NetworkMode === 'string' ? host.NetworkMode : '?',
    ports: [...ports, ...(host.PublishAllPorts === true ? ['(all)'] : [])],
    capAdd: list(host.CapAdd),
    securityOpt: list(host.SecurityOpt),
    devices: Array.isArray(host.Devices) ? host.Devices.length : 0,
    init: host.Init === true,
    user: typeof one.Config?.User === 'string' ? one.Config.User : '?',
    restart:
      typeof (host.RestartPolicy as { Name?: unknown } | undefined)?.Name === 'string'
        ? (host.RestartPolicy as { Name: string }).Name || 'no'
        : '?',
    memory: num(host.Memory),
    memorySwap: num(host.MemorySwap),
    pidsLimit: num(host.PidsLimit),
    cpuShares: num(host.CpuShares),
    mounts,
    env: list(one.Config?.Env),
  };
}

const GIB = 1024 ** 3;

/**
 * What a running instance container must be, read back from Docker rather than trusted from the argv that started it:
 * no socket, not privileged, bridge network, nothing published, no added capability, the exact mount list, user 1000.
 * An empty list means it is.
 */
export function containerProblems(
  facts: ContainerFacts,
  paths: SlotPaths,
  profileBin: string,
  logins: LoginMode = 'try',
): readonly string[] {
  const problems: string[] = [];
  if (!facts.running) problems.push('it is not running');
  if (facts.privileged) problems.push('it is privileged');
  if (facts.network !== 'bridge') problems.push(`its network is ${facts.network}, not bridge`);
  if (facts.ports.length > 0) problems.push(`it publishes ports (${facts.ports.join(', ')})`);
  if (facts.capAdd.length > 0) problems.push(`it adds capabilities (${facts.capAdd.join(', ')})`);
  if (facts.securityOpt.length > 0) problems.push(`it sets security options (${facts.securityOpt.join(', ')})`);
  if (facts.devices > 0) problems.push('it is given devices');
  if (!facts.init) problems.push('it has no init');
  if (facts.user !== CONTAINER_USER) problems.push(`it runs as ${facts.user}, not ${CONTAINER_USER}`);
  if (facts.restart !== 'no') problems.push(`its restart policy is ${facts.restart}`);
  if (facts.memory !== 8 * GIB || facts.memorySwap !== 8 * GIB) problems.push('its memory cap is not 8g (swap 8g)');
  if (facts.pidsLimit !== CONTAINER_LIMITS.pidsLimit) problems.push(`its pids limit is ${facts.pidsLimit}`);
  if (facts.cpuShares !== CONTAINER_LIMITS.cpuShares) problems.push(`its cpu shares are ${facts.cpuShares}`);
  if (facts.mounts.some(mount => mount.src.includes('docker.sock') || mount.dst.includes('docker.sock'))) {
    problems.push('it mounts a docker socket');
  }
  if (facts.mounts.some(exposesNixVar)) problems.push('it mounts /nix/var (or /nix), where the nix-daemon socket is');
  if (logins === 'try' && facts.mounts.some(mount => touchesRealLogins(mount.src, paths.userHome))) {
    problems.push("it mounts the owner's real ~/.claude, ~/.codex or ~/.claude.json (or a folder holding them)");
  }
  const wanted = instanceMounts(paths, logins).map(mountKey).sort();
  const actual = facts.mounts.map(mountKey).sort();
  if (wanted.join('\n') !== actual.join('\n'))
    problems.push(`its mounts are not exactly the allowed set:\n    ${actual.join('\n    ')}`);
  const env = envProblem(envNames(facts.env));
  if (env !== undefined) problems.push(env);
  const expectedPath = instanceEnv(paths, profileBin).PATH;
  if (!facts.env.includes(`FY_TRY_SLOT=${paths.slot}`)) problems.push('its FY_TRY_SLOT is not its slot');
  if (!facts.env.includes(`PATH=${expectedPath}`)) problems.push('its PATH is not the one it was given');
  return problems;
}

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
  // Any liftoff domain (liftoff.ai, liftoff.io, a sub-domain of either): the part after the last "@" names liftoff.
  if ((email.split('@').pop() ?? '').includes('liftoff')) return 'liftoff-address';
  if ((facts.organization ?? '').toLowerCase().includes('liftoff')) return 'liftoff-organization';
  if (!allowed.has(email)) return 'not-allowed';
  return undefined;
}

export const ACCOUNT_PROBLEM_SENTENCE: Readonly<Record<AccountProblem, string>> = {
  unreadable: 'the account could not be read',
  'not-allowed': 'the account is not a line of ~/.fy-try/allowed-accounts',
  'liftoff-address': 'the account is at a liftoff domain',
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

// ─── signing the try logins in ───────────────────────────────────────────────────────────────────────────────────

export type LoginHarness = 'claude' | 'codex';
export const LOGIN_HARNESSES: readonly LoginHarness[] = ['claude', 'codex'];
export const parseLoginHarness = (text: string | undefined): LoginHarness | undefined =>
  text === 'claude' || text === 'codex' ? text : undefined;

/** The harness's own sign-in, as arguments of its command (`claude auth login` exists in the pinned version). */
export const loginArgs = (harness: LoginHarness): readonly string[] =>
  harness === 'claude' ? ['auth', 'login'] : ['login', '--device-auth'];

/** A login prints a URL and reads a code: it needs a person's terminal on input and output. */
export const loginTerminalProblem = (stdinTty: boolean, stdoutTty: boolean): string | undefined =>
  stdinTty && stdoutTty
    ? undefined
    : "login needs a terminal on both input and output (it prints a link and reads a code); run this in the owner's terminal";

/**
 * The environment a login child gets: its own home and PATH, TERM, LANG, and nothing else. Nothing is copied from the caller
 * but those three, so a `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `ANTHROPIC_*` of the caller cannot point it at the real login.
 * `staging` is a fresh folder no container ever mounted: Claude's HOME is it (its `.claude` and `.claude.json` land in it);
 * Codex gets `<staging>/codex` as CODEX_HOME and the same HOME. The host harness never runs against a folder a container wrote.
 */
export function loginChildEnv(
  harness: LoginHarness,
  staging: string,
  caller: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  const common = {
    PATH: caller.PATH ?? '/usr/bin:/bin',
    TERM: caller.TERM ?? 'xterm-256color',
    LANG: caller.LANG ?? 'C.UTF-8',
  };
  return harness === 'claude'
    ? { HOME: staging, ...common }
    : { HOME: staging, CODEX_HOME: `${staging}/codex`, ...common };
}

/** One try login: not signed in, signed in and allowed, or signed in and refused by a named rule. */
export type LoginState =
  | { readonly kind: 'missing' }
  | { readonly kind: 'allowed' }
  | { readonly kind: 'refused'; readonly problem: AccountProblem }
  /** A link, FIFO or other non-plain file where a login file should be: never read. */
  | { readonly kind: 'tampered'; readonly path: string }
  /** A plain login file over its cap: never read. */
  | { readonly kind: 'tooLarge'; readonly path: string };

/** `facts` is the account read from the try login's file; `allowed` is the allowlist, absent when its file does not exist. */
export function loginState(facts: AccountFacts, allowed: ReadonlySet<string> | undefined): LoginState {
  if (facts.email === undefined || facts.email.trim() === '') return { kind: 'missing' };
  const problem = accountProblem(facts, allowed ?? new Set());
  return problem === undefined ? { kind: 'allowed' } : { kind: 'refused', problem };
}

/** `login status` text for one harness: never the address. */
export const loginStateText = (state: LoginState): string =>
  state.kind === 'missing'
    ? 'not signed in'
    : state.kind === 'allowed'
      ? 'signed in (allowed)'
      : state.kind === 'tampered' || state.kind === 'tooLarge'
        ? (state.kind === 'tampered' ? tamperedText : tooLargeText)(state.path)
        : `signed in (NOT allowed: ${ACCOUNT_PROBLEM_SENTENCE[state.problem]})`;

export const SIGN_IN_FIRST = 'Sign in the try logins first: fy-try login claude && fy-try login codex';

/** What `up` says about the two try logins: `undefined` when both are signed in and allowed. */
export function tryLoginsRefusal(states: Readonly<Record<LoginHarness, LoginState>>): string | undefined {
  if (LOGIN_HARNESSES.some(harness => states[harness].kind !== 'allowed')) {
    const refused = LOGIN_HARNESSES.filter(harness =>
      ['refused', 'tampered', 'tooLarge'].includes(states[harness].kind),
    );
    return refused.length === 0
      ? SIGN_IN_FIRST
      : `${SIGN_IN_FIRST}\n  (${refused.map(harness => `${harness}: ${loginStateText(states[harness])}`).join('; ')}; delete that login's folder under ~/.fy-try/logins and sign in again with a personal account)`;
  }
  return undefined;
}

/** What `login <harness>` says after the child exits 0 and its account was proved: never the address. */
export const loginDoneText = (harness: LoginHarness, state: LoginState): string =>
  state.kind === 'allowed'
    ? `✅ ${harness} try login is signed in (allowed)`
    : state.kind === 'missing'
      ? `${harness}: the sign-in ended but no account was written; run fy-try login ${harness} again`
      : state.kind === 'tampered' || state.kind === 'tooLarge'
        ? `${harness}: ${(state.kind === 'tampered' ? tamperedText : tooLargeText)(state.path)}`
        : `${harness}: signed in, but ${ACCOUNT_PROBLEM_SENTENCE[state.problem]}. Nothing was kept; sign in again with a personal account.`;

export const REAL_LOGINS_WARNING =
  "⚠️  --real-logins: this PR's code gets the owner's REAL Claude and Codex logins (~/.claude, ~/.claude.json, ~/.codex), read-write. It can read them, rewrite them, and plant hooks or MCP servers his own ferrets will run.";

/** The most a printed container-written string shows; a longer one ends in an ellipsis. */
export const PLAIN_TEXT_MAX_CHARS = 120;

/**
 * A string a CONTAINER wrote (a runtime's name or store, an environment name, a refusal sentence quoting one), made safe to
 * print on the owner's terminal: every control character (ESC and so every terminal escape sequence, CR, newline, NUL, the C1
 * range) becomes `?`, so it can neither recolour, move the cursor, retitle the window nor forge a line, and a very long one
 * is cut. Not a parser of escapes: it removes the one byte that starts them.
 */
export function plainText(value: unknown, maxChars: number = PLAIN_TEXT_MAX_CHARS): string {
  const text = typeof value === 'string' ? value : String(value);
  const flat = text.replace(/\p{Cc}/gu, '?');
  const chars = Array.from(flat);
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : flat;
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
 * The keys a login file may carry and still be "the host's own sign-in". `harness` and `store: host` say which harness and
 * that its credential stays in the host's own folder; `pool` (which pool of the owner's logins it belongs to), `label` (a
 * name to show) only describe the login to the person. Neither says WHERE the credential comes from. Everything else is
 * refused: `home`, `path` and `env` can point the harness at another folder or account, and a nested block (`budget:`, and
 * `disabled:`, which the logins schema makes a block) cannot be read line by line here, so it is not trusted either.
 */
export const PLAIN_HOST_KEYS: readonly string[] = ['harness', 'store', 'pool', 'label'];

/** Why a login file is NOT the plain host sign-in, in one sentence naming the keys; `undefined` when it is. */
export function loginPlainHostProblem(yamlText: string): string | undefined {
  const lines = yamlText.split('\n').filter(line => line.trim() !== '' && !line.trimStart().startsWith('#'));
  const keys: string[] = [];
  for (const line of lines) {
    const key = (/^([A-Za-z_][\w-]*):\s*(.*)$/u.exec(line) ?? [])[1];
    if (key === undefined) return 'it has a nested or unreadable line, which could point the harness at another folder';
    keys.push(key);
  }
  if (new Set(keys).size !== keys.length) return 'a key is written twice';
  const refused = keys.filter(key => !PLAIN_HOST_KEYS.includes(key));
  if (refused.length > 0) {
    return `the key${refused.length > 1 ? 's' : ''} ${refused.join(', ')} could change where the credential comes from (allowed: ${PLAIN_HOST_KEYS.join(', ')})`;
  }
  if (!/^store:\s*host\s*$/mu.test(yamlText)) return 'it is not store: host';
  return undefined;
}

/**
 * Whether a login file says only "this harness, kept in the host's own folder": no `home`, `path` or variable that could
 * point it at another login (`pool` and `label` are allowed, see PLAIN_HOST_KEYS). With the daemon's environment
 * proven free of CLAUDE_CONFIG_DIR / CODEX_HOME, such a login is the harness's own default folder under HOME: `~/.claude` / `~/.codex`.
 */
export const loginIsPlainHost = (yamlText: string): boolean => loginPlainHostProblem(yamlText) === undefined;

/** What a failed login check removes. A rebuild keeps the owner's runtimes, logins and config: only what THIS call made goes. */
export interface ProofFailurePlan {
  /** Runtime names this call linked: the only runtimes a failure may remove, on a new instance or a rebuild. */
  readonly removeRuntimes: readonly string[];
  /** The new container is always removed: it failed the check. */
  readonly removeContainer: true;
  /** Start the old instance again (the exit hooks do it). Never after a safety failure: those stay removed. */
  readonly restartOld: boolean;
}

export function proofFailurePlan(input: {
  readonly rebuild: boolean;
  readonly linkedThisCall: readonly string[];
  readonly safetyProblem: boolean;
}): ProofFailurePlan {
  return {
    removeRuntimes: input.linkedThisCall,
    removeContainer: true,
    restartOld: input.rebuild && !input.safetyProblem,
  };
}

/**
 * The seed files a call writes: all of them on a new instance; on a rebuild only the ones that are ABSENT. Whether a file
 * exists is read from the disk (`exists`), never from `config status`: a status that fails, does not parse or calls the file
 * held or broken must not turn the owner's file into a rewrite.
 */
export const seedsToWrite = (
  rebuild: boolean,
  exists: (file: string) => boolean,
  files: readonly string[],
): readonly string[] => (rebuild ? files.filter(file => !exists(file)) : files);

/** Run a plan through the two ports. Nothing outside the plan is touched. */
export function applyProofFailure(
  plan: ProofFailurePlan,
  ports: { readonly removeRuntime: (name: string) => void; readonly removeContainer: () => void },
): void {
  for (const name of plan.removeRuntimes) ports.removeRuntime(name);
  ports.removeContainer();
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

/** A pairing screen that ended because the person pressed Ctrl-C: the signal, or the 128+signal exit a container's tty reports. */
export const wasInterrupted = (code: number, signal: string | undefined): boolean =>
  signal !== undefined || code === 130 || code === 143;

/**
 * The sample project, INSIDE the container but outside the daemon's own home: the daemon registers only folders outside its
 * home (the kernel's `imports` root refuses the rest), so `FY_HOME/sample` cannot be a project. It lives in the container's
 * own writable layer, which needs no mount and goes with the container; every `up` makes it again.
 */
export const sampleDir = (userHome: string): string => `${userHome}/sample`;
export const SAMPLE_SCRIPT = [
  'set -e',
  'mkdir -p "$1"',
  'cd "$1"',
  'if [ ! -d .git ]; then',
  "  printf '# sample\\n\\nA folder to try this instance in. Safe to change.\\n' > README.md",
  '  git init --quiet',
  '  git add README.md',
  '  git -c user.name=fy-try -c user.email=fy-try@localhost commit --quiet -m sample',
  'fi',
].join('\n');

// ─── the connect link (`fy-try link`) ────────────────────────────────────────────────────────────────────────────────

/**
 * How long a code lives. Every fy-try build (try logins or real) is a try build, so its daemon mints two hours, full stop;
 * there is no shorter option on any daemon. The daemon's own constant is `TRY_PAIRING_CODE_TTL_SECONDS` (a test pins the two equal).
 */
export const TRY_LINK_MINUTES = 120;
export const NORMAL_LINK_MINUTES = 2;
/** The longest `--roll` may keep a file alive. */
export const MAX_ROLL_MINUTES = 720;
/** `--roll` mints again this long before the current code expires (never earlier), or once a device has paired. */
export const ROLL_REMINT_BEFORE_MS = 5 * 60_000;

/**
 * Whether an `up` compiles the try switch in: EVERY fy-try build does, real logins or not (owner order, 2026-12-11). The switch is
 * compile-time and only fy-try's in-container compile and the try app's workflow can set it; a release can never carry it.
 */
export const buildsAsTry = (): true => true;

/** What `link` says about a real-login instance: a note only. It no longer refuses, and `--owner-asked` is accepted and ignored. */
export const REAL_LOGIN_NOTE = "this instance has the owner's real logins mounted";

/** What `link` was asked to do, or why it was not understood. */
export type LinkRequest =
  | {
      readonly kind: 'mint';
      readonly pr: number;
      readonly out: string;
      readonly replace: boolean;
      readonly rollMinutes: number | undefined;
    }
  | { readonly kind: 'forget'; readonly pr: number; readonly file: string }
  | { readonly kind: 'refused'; readonly sentence: string };

export const LINK_USAGE = `usage: fy-try link <pr> --out <file> [--replace] [--roll <minutes 1-${MAX_ROLL_MINUTES}>] [--owner-asked (ignored)]   |   fy-try link <pr> --forget <file>`;

const refusedLink = (sentence: string): LinkRequest => ({ kind: 'refused', sentence });

/** `link`'s arguments (after the verb). `--flag value` and `--flag=value` both work; anything else is refused with the usage. */
export function parseLinkArgs(args: readonly string[]): LinkRequest {
  const [prText, ...rest] = args;
  const pr = parsePr(prText);
  if (pr === undefined) return refusedLink(`link needs a pull request number. ${LINK_USAGE}`);
  let out: string | undefined;
  let forget: string | undefined;
  let roll: string | undefined;
  let replace = false;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] ?? '';
    const [name, inline] =
      arg.startsWith('--') && arg.includes('=')
        ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
        : [arg, undefined];
    const value = (): string | undefined => {
      if (inline !== undefined) return inline;
      index += 1;
      return rest[index];
    };
    if (name === '--out') out = value();
    else if (name === '--forget') forget = value();
    else if (name === '--roll') roll = value();
    else if (name === '--replace' && inline === undefined) replace = true;
    else if (name === '--owner-asked' && inline === undefined)
      continue; // accepted and ignored: every fy-try build is a try build
    else return refusedLink(`unknown argument ${JSON.stringify(arg.slice(0, 40))}. ${LINK_USAGE}`);
  }
  if (forget !== undefined) {
    if (out !== undefined || roll !== undefined || replace) {
      return refusedLink(`--forget stands alone. ${LINK_USAGE}`);
    }
    return forget === '' ? refusedLink(`--forget needs a file. ${LINK_USAGE}`) : { kind: 'forget', pr, file: forget };
  }
  if (out === undefined || out === '') {
    return refusedLink(`--out <file> is required: the link is never printed, only written to a file. ${LINK_USAGE}`);
  }
  let rollMinutes: number | undefined;
  if (roll !== undefined) {
    if (!/^[1-9][0-9]{0,2}$/u.test(roll) || Number(roll) > MAX_ROLL_MINUTES) {
      return refusedLink(`--roll takes whole minutes from 1 to ${MAX_ROLL_MINUTES}. ${LINK_USAGE}`);
    }
    rollMinutes = Number(roll);
  }
  return { kind: 'mint', pr, out, replace, rollMinutes };
}

/** The one line of a `fy pair --no-wait` screen that is this PR's link, or `undefined` (none, or more than one different). */
export function linkLineOf(screen: string, pr: number): string | undefined {
  const pattern = new RegExp(
    `^https://try-pr-${pr}\\.ferretry-try\\.pages\\.dev/pair#v1;[A-Za-z0-9._~%;=&+:,/@!*'()$-]+$`,
    'u',
  );
  const lines = new Set(
    screen
      .split('\n')
      .map(line => line.trim())
      .filter(line => pattern.test(line)),
  );
  return lines.size === 1 ? [...lines][0] : undefined;
}

/** The seconds a `fy pair` screen says the code has left (`Expires in 59:58`), or `undefined`. */
export function expiresSecondsOf(screen: string): number | undefined {
  const match = /Expires in (\d{1,3}):(\d{2})/u.exec(screen);
  return match?.[1] === undefined || match[2] === undefined ? undefined : Number(match[1]) * 60 + Number(match[2]);
}

export type LinkVerdict =
  | { readonly kind: 'ok'; readonly minutes: number; readonly seconds: number; readonly note: string | undefined }
  | { readonly kind: 'refused'; readonly sentence: string };

/**
 * What the DAEMON actually minted decides what is said, never the mode alone: the screen's own clock is read. About an hour is
 * the two-hour link (a real-login instance adds the one line saying its real logins are mounted). About two minutes means that build
 * predates long links (or was built without the switch): the file is still written, with a sentence, because a two-minute
 * link is a true link. Anything else is refused.
 */
export function linkVerdict(logins: LoginMode | undefined, expiresSeconds: number | undefined): LinkVerdict {
  if (expiresSeconds === undefined) {
    return { kind: 'refused', sentence: 'the daemon did not say when its code expires, so the link was not written' };
  }
  const short = expiresSeconds <= 125;
  const long = expiresSeconds >= TRY_LINK_MINUTES * 60 - 120 && expiresSeconds <= TRY_LINK_MINUTES * 60 + 5;
  if (long) {
    return {
      kind: 'ok',
      minutes: TRY_LINK_MINUTES,
      seconds: expiresSeconds,
      note: slotLogins(logins) === 'real' ? REAL_LOGIN_NOTE : undefined,
    };
  }
  if (short) {
    return {
      kind: 'ok',
      minutes: NORMAL_LINK_MINUTES,
      seconds: expiresSeconds,
      note: 'this instance was built without long links (or from a PR that lacks them), so its link lasts 2 minutes; rebuild it with fy-try up <pr> for two hours',
    };
  }
  return {
    kind: 'refused',
    sentence: `the daemon minted a code of ${expiresSeconds} s, which is neither 2 minutes nor 2 hours; the link was not written`,
  };
}

/** What `link` prints on success: where, how long, and never the link. */
export const linkWrittenSentence = (pr: number, file: string, minutes: number): string =>
  `wrote a ${minutes}-minute single-use link for PR ${pr} to ${file}`;

/**
 * `--roll`: whether to mint again now. ONLY when a device has paired since the last mint (its code is spent) or when the current
 * code is within `ROLL_REMINT_BEFORE_MS` of expiring (a shorter code, at most twice as long as that, uses a quarter of its life),
 * NEVER earlier: a newer mint kills the live code, and the owner may be about to use the one in the file.
 */
export function shouldRemint(facts: {
  readonly now: number;
  readonly expiresAt: number;
  readonly mintedAt: number;
  readonly devicesNow: number | undefined;
  readonly devicesAtMint: number | undefined;
}): 'paired' | 'expiring' | undefined {
  if (facts.devicesNow !== undefined && facts.devicesAtMint !== undefined && facts.devicesNow > facts.devicesAtMint) {
    return 'paired';
  }
  const life = facts.expiresAt - facts.mintedAt;
  const window = Math.min(ROLL_REMINT_BEFORE_MS, life / 4);
  return facts.now >= facts.expiresAt - window ? 'expiring' : undefined;
}

/** `fy device ls --json` → how many devices are paired (`undefined` when the answer is not that document). */
export function deviceCount(value: unknown): number | undefined {
  const devices = (value as { devices?: unknown } | null)?.devices;
  return Array.isArray(devices) ? devices.length : undefined;
}

/** What `fy-try` says when `slots.json` is not a plain file it can read: it is never read, and nothing is built or minted from it. */
export const slotsUnreadableSentence = (path: string, kind: 'tampered' | 'tooLarge'): string =>
  kind === 'tooLarge'
    ? `${path} is too large; refusing to read it. Delete it only if no instance should be kept.`
    : `${path} is not a plain file (a link, FIFO or hard link?); refusing to read it. Look at it, then delete it only if no instance should be kept.`;

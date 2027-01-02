/**
 * `banned-globals` (§7.7, spine §4 rule 5): a subsystem reaches the clock, the file system, the environment, the
 * network or processes around the kernel ports. Refused outside the kernel's own host and test host: `Date.now`,
 * `new Date()` with no argument, `setTimeout`/`setInterval`/`setImmediate`, `fetch`, `process.env`,
 * `process.platform`, `Bun.spawn`/`Bun.spawnSync`/`Bun.file`/`Bun.write`, `homedir`, and imports of `fs` and
 * `child_process`. Tests are exempt (they drive the test host's ports).
 *
 * A browser APP half (`<plugin>/app/**`) runs in the browser, not under the kernel (DECISIONS-2 #4): it has no clock
 * port, so `setTimeout`, `setInterval`, `Date.now` and `new Date()` are allowed there (`setImmediate` is not a browser API). It is still refused `fetch`, `process`, `Bun`,
 * `fs` and `child_process`: it reaches its daemon only through the one client it is handed.
 */
import { relative, sep } from 'node:path';
import { type AstNode, type Check, type Finding, memberPath, parseFile, runMain, walk } from '../gen/lib/check.ts';
import { areaOf } from '../gen/lib/imports.ts';
import type { WorkspacePackage } from '../gen/lib/workspace.ts';
import { loadWorkspace, sourceFiles } from '../gen/lib/workspace.ts';

const BANNED_MEMBERS = new Map<string, string>([
  ['Date.now', 'use kernel.clock.now()'],
  ['process.env', 'declare config, or take it from a kernel port'],
  ['process.platform', 'take it from a kernel port'],
  ['Bun.spawn', 'use kernel.spawn'],
  ['Bun.spawnSync', 'use kernel.spawn'],
  ['Bun.file', 'use kernel.state or a root handle'],
  ['Bun.write', 'use kernel.state or a root handle'],
  ['os.homedir', 'use a declared root'],
]);
/** What a browser app half may use: the page's own clock and timers (DECISIONS-2 #4). */
const BROWSER_ALLOWED = new Set(['Date.now', 'new Date()', 'setTimeout', 'setInterval']);
const BANNED_CALLS = new Map<string, string>([
  ['setTimeout', 'use kernel.clock.after'],
  ['setInterval', 'use kernel.clock.every or a job'],
  ['setImmediate', 'use kernel.clock'],
  ['fetch', 'use kernel.fetch'],
  ['homedir', 'use a declared root'],
]);
const BANNED_MODULES = new Map<string, string>([
  ['fs', 'use kernel.state or a root handle'],
  ['fs/promises', 'use kernel.state or a root handle'],
  ['child_process', 'use kernel.spawn'],
]);

function bareModule(specifier: string): string {
  return specifier.startsWith('node:') ? specifier.slice(5) : specifier;
}

/** Findings for one file. Pure over its source; the planted-violation tests call it directly. */
export function bannedIn(file: string, where = file, browser = false): Finding[] {
  const check = 'banned-globals';
  const findings: Finding[] = [];
  const parsed = parseFile(file);
  const add = (node: AstNode, what: string, fix: string): void => {
    findings.push({ check, where: `${where}:${parsed.line(node.start)}`, message: `${what}: ${fix}` });
  };
  walk(parsed.program, (node, parents) => {
    const parent = parents[parents.length - 1];
    if (
      parents.some(
        p =>
          p.type.startsWith('TS') &&
          p.type !== 'TSAsExpression' &&
          p.type !== 'TSNonNullExpression' &&
          p.type !== 'TSSatisfiesExpression',
      )
    )
      return;
    if (
      node.type === 'ImportDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportAllDeclaration'
    ) {
      const source = (node.source as { value?: string } | null)?.value;
      if (source === undefined) return;
      const fix = BANNED_MODULES.get(bareModule(source));
      if (fix !== undefined && node.importKind !== 'type' && node.exportKind !== 'type')
        add(node, `imports ${source}`, fix);
      if (bareModule(source) === 'os')
        for (const spec of (node.specifiers as readonly AstNode[] | undefined) ?? [])
          if ((spec.imported as { name?: string } | undefined)?.name === 'homedir')
            add(spec, 'imports homedir', 'use a declared root');
      return;
    }
    if (node.type === 'MemberExpression') {
      const path = memberPath(node);
      if (path === undefined) return;
      const key = path.slice(0, 2).join('.');
      const fix = BANNED_MEMBERS.get(key);
      // Report the outermost two-segment chain once, not each prefix.
      if (fix !== undefined && path.length === 2 && !(browser && BROWSER_ALLOWED.has(key))) add(node, key, fix);
      return;
    }
    if (node.type === 'NewExpression') {
      const callee = node.callee as AstNode;
      if (callee.type === 'Identifier' && callee.name === 'Date' && (node.arguments as readonly unknown[]).length === 0)
        if (!browser) add(node, 'new Date()', 'use kernel.clock.now()');
      return;
    }
    if (node.type === 'Identifier') {
      const fix = BANNED_CALLS.get(node.name as string);
      if (fix === undefined || parent === undefined || (browser && BROWSER_ALLOWED.has(node.name as string))) return;
      const asProperty =
        (parent.type === 'MemberExpression' && parent.property === node && parent.computed !== true) ||
        ((parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') &&
          parent.key === node &&
          parent.computed !== true);
      const declared =
        (parent.type === 'VariableDeclarator' && parent.id === node) ||
        (parent.type === 'FunctionDeclaration' && parent.id === node) ||
        parent.type === 'ImportSpecifier';
      if (!asProperty && !declared) add(node, node.name as string, fix);
    }
  });
  return findings;
}

/**
 * Code that runs OUTSIDE the kernel, so it has no kernel ports to reach the world through (lead decision 17). Each
 * entry is a package-relative folder or file, matched by prefix, with its reason; an entry ending in `.ts`/`.tsx` names ONE file and matches it exactly; nothing else is exempt.
 */
export const OUTSIDE_THE_KERNEL: readonly { readonly pkg: string; readonly folder: string; readonly reason: string }[] =
  [
    {
      pkg: 'conversation',
      folder: 'app/vite-durian.ts',
      reason:
        'a build-time Vite plugin the shell config registers: it runs the installed Durian package stylesheet script with bun; it never runs in a browser or a daemon',
    },
    {
      pkg: 'voice',
      folder: 'app/vite-voice.ts',
      reason:
        "a build-time Vite plugin the shell config registers (the Voice speech workers' build): it reads one installed .wasm file (libopus) into the phone's Opus worker script; it never runs in a browser or a daemon",
    },
    { pkg: 'connections', folder: 'worker/', reason: 'the standalone Cloudflare relay Worker, deployed on its own' },
    {
      pkg: 'ferretry-harness',
      folder: 'agent/',
      reason: 'the agent process fy acp runs under the ACP runner, outside any kernel',
    },
    {
      pkg: 'remotes',
      folder: 'agent/',
      reason:
        'the worker program (fyw), its own process on another machine, outside any kernel: it registers with a daemon over a relay, keeps its key in one 0600 file and reads its own clock',
    },
    { pkg: 'registry', folder: 'worker/', reason: 'the standalone Cloudflare catalog Worker, deployed on its own' },
    {
      pkg: 'logins',
      folder: 'scripts/publish-model-catalog.ts',
      reason: 'a build-time script the app build runs to write dist/catalog; it never runs inside a daemon',
    },
    {
      pkg: 'logins',
      folder: 'scripts/suggestions-source.ts',
      reason:
        'the build-time reader of models.dev and LiteLLM for the published suggestions (and its --refresh); it never runs inside a daemon',
    },
    {
      pkg: 'logins',
      folder: 'scripts/built-ins.ts',
      reason:
        'a developer-run generator that writes daemon/lib/built-ins.json from the shipped YAML (and its --check); it never runs inside a daemon',
    },
    {
      pkg: 'feed',
      folder: 'scripts/poll.ts',
      reason:
        "the model-feed poller the hourly workflow's keyless `poll` job runs with plain node (it reads models.dev and OpenRouter and writes a file); it never runs inside a daemon",
    },
    {
      pkg: 'feed',
      folder: 'scripts/sign.ts',
      reason:
        "the model-feed signer the workflow's `sign` job runs with plain node and no installed package (it reads the key from stdin and writes the signed site); it never runs inside a daemon",
    },
    {
      pkg: 'ferrets',
      folder: 'tail/adapters/transcript-files.ts',
      reason:
        "the Tail host's transcript reader: the Tail host is its own process (fyd tails, possibly on another machine), outside any kernel; it reads a harness transcript by position through the kernel's descriptor walk over its own harness homes, and watches the file with fs.watch",
    },
    {
      pkg: 'mcp',
      folder: 'tail/adapters/wrapper-child.ts',
      reason:
        "the Tail host's one spawn of an MCP wrapper: the host is its own process (fyd tails, possibly on another machine), outside any kernel, and the wrapper must be a child of the host so that it ends with it; it reads a short allowlist of its own environment names and writes the wrapper's control lines to its stdin",
    },
    {
      pkg: 'ferrets',
      folder: 'daemon/adapters/tail-rows-sqlite.ts',
      reason:
        "the Tail host's database reader thread (a worker of the Tail host, outside any kernel): it opens a harness's database read-only through bun:sqlite and, after SQLite's own open, looks at the path once (lstat, a link not followed) to compare the object with the one the host's descriptor walk proved; it writes nothing",
    },
    {
      pkg: 'ferrets',
      folder: 'tail/hosted.ts',
      reason:
        "the Tail host's program: it makes its own private state folder (0700) in the process that is the Tail host, outside any kernel state port",
    },
    {
      pkg: 'kernel',
      folder: 'worker-db/local.ts',
      reason:
        'the worker database of a hosted process with no worker thread or state port: it opens its one file and makes it private (0600) itself',
    },
    {
      pkg: 'connections',
      folder: 'daemon/adapters/webrtc/node-datachannel-engine.ts',
      reason: 'the WebRTC native engine (node-datachannel), loaded below the carrier rather than through a port',
    },
    {
      pkg: 'browsers',
      folder: 'daemon/worker/adapters/',
      reason: 'the agent-browser worker, its own process (lead decision, port-browsers r1)',
    },
    {
      pkg: 'browsers',
      folder: 'daemon/worker/main.ts',
      reason: 'the agent-browser worker entry, run as its own Node process (lead decision, port-browsers r1)',
    },
    {
      pkg: 'browsers',
      folder: 'daemon/proxy/firewall/marker-reader.ts',
      reason:
        'reads the root-owned loopback firewall marker under /etc, a host file outside every declared root (lead ruling, banned-globals r1)',
    },
    {
      pkg: 'browsers',
      folder: 'daemon/tools/adapters/staged-files.ts',
      reason:
        'opens staged copies O_NOFOLLOW|O_EXCL (O_TRUNC when overwrite is set) and streams a bounded binary copy, which no root handle does; it also places the daemon upload copies and sweeps the upload directory with a recursive rm (lead ruling, banned-globals r1)',
    },
    {
      pkg: 'browsers',
      folder: 'daemon/worker/control/adapters/profile-store.ts',
      reason:
        'Chrome takes a real --user-data-dir: real profile directories, SingletonLock readlink, O_EXCL lease files (lead ruling, banned-globals r1)',
    },
    {
      pkg: 'browsers',
      folder: 'daemon/worker/control/adapters/login-runtime.ts',
      reason:
        'real directories and files that Xvfb, x11vnc and Chrome read by path: the Xauthority cookie and the VNC password file; it also probes the Chrome executable candidates with existsSync (lead ruling, banned-globals r1)',
    },
    {
      pkg: 'browsers',
      folder: 'daemon/adapters/host.ts',
      reason:
        'host facts: the named environment variables only, platform and architecture, the program search path, path existence (existsSync, for Chrome and worker discovery), this executable (realpathSync of execPath) and its worker (lead ruling, banned-globals r1)',
    },
    {
      pkg: 'access',
      folder: 'cli/adapters/pair/browser-opener.ts',
      reason:
        'fy itself opens a browser on the person desktop from their terminal, and writes the pairing redirect page (a live credential, wx 0600) into the state home and removes it with a recursive rm (lead ruling banned-globals r1)',
    },
    {
      pkg: 'access',
      folder: 'cli/adapters/pairing-redirect-sweep.ts',
      reason:
        'fy itself sweeps its own pairing redirect files, a live credential, in the home it runs in (lead ruling)',
    },
    {
      pkg: 'access',
      folder: 'cli/adapters/host.ts',
      reason:
        'fy at the person terminal: its state home (FY_HOME, the home directory) and the prompt it reads (lead ruling)',
    },
    {
      pkg: 'accounts',
      folder: 'cli/adapters/terminal.ts',
      reason: 'fy at the person terminal: the hidden-read prompt and the pane session variables (lead ruling)',
    },
    {
      pkg: 'browsers',
      folder: 'cli/adapters/picture-file.ts',
      reason:
        'fy at the person terminal writes the screenshot to the file the person named, a path outside every declared root; the file holds only the picture bytes the daemon sent (owner-ruled gap: the CLI half has no file-write port)',
    },
    {
      pkg: 'registry',
      folder: 'cli/adapters/export-file.ts',
      reason:
        'fy at the person terminal writes the signed catalog file to the path the person named, outside every declared root: create-exclusive, or a temp file renamed over, a symbolic link refused; the file holds only what the daemon signed (v4 FileRegistryWriter; same owner-ruled gap as the Browsers screenshot: the CLI half has no file-write port)',
    },
    {
      pkg: 'registry',
      folder: 'cli/adapters/site-folder.ts',
      reason:
        'fy at the person terminal looks into the folder the person named for a made site and makes the one folder level it needs: it lists without following a link, reads only plain files, deletes nothing, and writes no file (the files go through export-file.ts, which refuses a link); a path outside every declared root',
    },
    {
      pkg: 'board',
      folder: 'cli/adapters/design-disk.ts',
      reason:
        "fy at a terminal reads the design's folder that was named (its pages and pictures, a path outside every declared root) to send it to the daemon, and writes a design into a new or empty folder: a link is never followed, a folder too deep or with too many files is refused, each file is made new and nothing that exists is written over or deleted (same owner-ruled gap as the Registry export: the CLI half has no folder port)",
    },
    {
      pkg: 'tools',
      folder: 'cli/adapters/disk-package-folder.ts',
      reason:
        'fy at the person terminal reads the package folder the person named (tool.yaml and its skill folder, a path outside every declared root) to send it to the daemon: lstat, a directory listing and text reads only; a link, a file past the skill size bounds or a depth past 8 is refused, nothing is written (Registry 4a; same owner-ruled gap as the Registry export: the CLI half has no directory-read port)',
    },
    {
      pkg: 'worker-access',
      folder: 'cli/adapters/out-file.ts',
      reason:
        'fy at a terminal writes the bytes a command printed into the one file that was named with --out (a path outside every declared root), 0600, piece by piece as they come; it reads nothing and deletes nothing (same owner-ruled gap as the Registry export: the CLI half has no file port)',
    },
    {
      pkg: 'worker-access',
      folder: 'cli/adapters/own-terminal.ts',
      reason:
        'the fy that stands in a live terminal reads the one word the daemon wrote for it, 0600 under this plugin’s own state, by the path the daemon handed it: at most 64 bytes, a link is not followed, and the file is taken away at once so that the word counts once (the CLI half reads no state file)',
    },
    {
      pkg: 'git-accounts',
      folder: 'cli/adapters/regular-file.ts',
      reason:
        "fy at the ferret's terminal asks `lstat`/`stat` (never an open) whether a `.git` file or `HEAD` in the folder it runs in is a regular file (and, for the file a ferret names for a text, whether it is one or a link, and whether the home folder lies in the checkout under another name) before `fy gh` reads it, because opening a FIFO there blocks for good; it reads no content, and the CliContext has no stat or non-blocking read (E6 L52, end-list plan)",
    },
    {
      pkg: 'git-accounts',
      folder: 'daemon/adapters/agent-processes.ts',
      reason:
        "the boot sweep reads this user's process table WITHOUT running a program found on PATH (a planted `ps` could name any same-user pid): /proc/<pid>/cmdline and /proc/<pid>/status on Linux, and the host platform name to choose between that and the absolute system ps; it reads nothing but those two files and `stat`s the system ps candidates, and signals only a pid it matched and re-read (E6 security round; kernel.processes answers about a folder of its own roots only, not an ssh-agent socket path)",
    },
    {
      pkg: 'accounts',
      folder: 'daemon/adapters/ssh-grant-agent.ts',
      reason:
        'the daemon creates 0700 per-grant agent folders and authenticates its own spawned agent with Linux SO_PEERCRED or Darwin LOCAL_PEERPID on the same descriptor used to load a destination-constrained key; no kernel port exposes peer credentials (W3-3b security round, lead decision)',
    },
    {
      pkg: 'accounts',
      folder: 'daemon/adapters/agent-processes.ts',
      reason:
        "the boot sweep of the SSH key agents reads this user's process table WITHOUT running a program found on PATH (a planted `ps` could name any same-user pid): /proc/<pid>/cmdline and /proc/<pid>/status on Linux, and the host platform name to choose between that and the absolute system ps; it matches legacy `ak-` agents and destination-constrained agents in `sg-` grant folders; kernel.processes answers about a folder of its own roots only, not an ssh-agent socket path",
    },
    {
      pkg: 'git-accounts',
      folder: 'cli/adapters/ssh.ts',
      reason:
        'fy git-ssh, run by git as core.sshCommand in the ferret terminal, execs the ONE absolute ssh binary with argv the daemon approved and inherited stdio so the pack stream flows; never through a shell (lead ruling, like terminals tmux-attacher)',
    },
    {
      pkg: 'acp',
      folder: 'daemon/adapters/process-groups.ts',
      reason:
        "the boot's reaper of agent children a SIGKILLed daemon left running: it reads one pid's start mark and group (/proc/<pid>/stat on Linux, the absolute system ps with an empty environment on macOS) and signals the process group of a leader it has just matched to the recorded start mark; kernel.processes answers about a folder of its own roots only, and no kernel port signals a group (D1 review round 2)",
    },
    {
      pkg: 'terminals',
      folder: 'daemon/adapters/call-meter/proc-reads.ts',
      reason:
        "the call meter's own worker thread reads a few dozen tiny /proc files per look (stat, statm, task children, uptime) with blocking reads, never the daemon's loop: a ferret's process tree is not a declared root or a state file, no kernel port reads it for a worker, and blocking reads measured 4x cheaper in CPU than the async API; it stamps each look with Date.now() beside the uptime read, the same clock as the transcript's own times; it opens no other /proc file (no cmdline, environ, exe, cwd or fd) and keeps no name",
    },
    {
      pkg: 'terminals',
      folder: 'cli/adapters/jobs/process-ports.ts',
      reason:
        "the `fy job attach` process reading itself: its stdout's target under /proc (the Claude task id), its pid and cwd, the TERM/HUP/INT it must hear, the clock and timers of its poll loop and its own exit once detached; it runs in the caller's shell, outside the daemon and its kernel ports",
    },
    {
      pkg: 'terminals',
      folder: 'cli/adapters/attach/tmux-attacher.ts',
      reason: 'fy itself attaches the person terminal to tmux (lead ruling)',
    },
    // `fy history claim` (c58-36): the wrapper's claim before it `exec`s a resumed harness runs in the person's own
    // terminal with no daemon, so the kernel's ports (which a CLI half does not get for these) cannot be the way to
    // the files, the lock or the process table. Ruled by the lead (britnee, c58-36b): each file is one entry, and the
    // reach is only Ferrets' own `conversation-leases` state tree (never a pool an agent writes). The daemon's twin
    // (daemon/adapters/session/lifecycle/conversation-lease-*.ts) shares the on-disk protocol and only the contract.
    {
      pkg: 'ferrets',
      folder: 'cli/adapters/history/file-lock.ts',
      reason:
        'the exclusive flock(2) on the pool lock file, through bun:ffi and the host platform name for the C library (integers only; the kernel drops the lock when its holder closes it or dies)',
    },
    {
      pkg: 'ferrets',
      folder: 'cli/adapters/history/host-process-starts.ts',
      reason:
        'tells one run of a pid from a later process that reuses the number: /proc/<pid>/stat on Linux, `ps -o lstart=` by absolute path elsewhere (v4 HostProcessStarts)',
    },
    {
      pkg: 'ferrets',
      folder: 'cli/adapters/history/state-lease-disk.ts',
      reason:
        'reads, lists and locks the conversation lease files in Ferrets own state tree, opened without following a link (the CliContext state port has no read, list or lock); writes and removes go through the state port; the wait for the lock uses the host clock and a timer',
    },
    {
      pkg: 'ferrets',
      folder: 'cli/adapters/history/host-lease-store.ts',
      reason: 'binds the lease store to the real process table and wall clock for `fy history claim`',
    },
    {
      pkg: 'ferrets',
      folder: 'daemon/adapters/session/lifecycle/conversation-lease-disk.ts',
      reason:
        'the daemon half of the same lease files as `fy history claim`: reads a lease and opens the pool lock without following a link (the state port reads no capped, link-refusing lease and has no lock); writes, removes and lists go through the state port, and the clock, platform and process table are the kernel ports handed in',
    },
    {
      pkg: 'terminals',
      folder: 'daemon/adapters/host/fs.ts',
      reason:
        'the single host-fs seam for owner-named executables, output files, working-directory checks (stat of any cwd path) and login shells outside FY_HOME, and the /proc and /sys reads; it also reaches this process pid and uid, process.kill (signals), the CPU and memory counts, userInfo and process.platform; its one environment read is SHELL (lead ruling, DECISIONS-2 #21)',
    },
    {
      pkg: 'voice',
      folder: 'daemon/adapters/host-pipe.ts',
      reason:
        'reads (never closes: the child handle owns it) the raw descriptor the spawn port hands over as the frame pipe of a speech host (extraPipes): no kernel port reads a descriptor, and the frames must not share stdout with the output of a native library',
    },
    {
      pkg: 'mcp',
      folder: 'daemon/worker/mcp-wrapper.ts',
      reason:
        "the MCP wrapper is its own child process, outside the daemon's loop: it serves one signed-in server's address, calls that server (fetch) and reads the process's own clock and timers; it takes everything (the server, where to listen, the token) from its stdin and writes its two events to stdout, and the kernel's ports are the daemon's, not a child's",
    },
    {
      pkg: 'voice',
      folder: 'daemon/worker/voice-host.ts',
      reason:
        'the voice host is its own child process: it writes its answers to fd 3, the frame pipe the daemon gave it, so a native library printing on stdout cannot be read as a broken frame',
    },
    {
      pkg: 'voice',
      folder: 'daemon/worker/bulk-ops.ts',
      reason:
        "the voice host's bulk lane (a thread of the host child, never the daemon's loop): it hashes a model file and writes a download 64 KiB at a time under the models folder the daemon names, so no file is ever held whole in the daemon; no kernel port reads or writes a file by piece",
    },
    {
      pkg: 'voice',
      folder: 'daemon/worker/pinned.ts',
      reason:
        'an engine worker (a thread of the voice host child) reads the model file it was told the path and pin of, and hashes the bytes it just read, so what it loads is exactly what it checked and the daemon never holds a model',
    },
    {
      pkg: 'voice',
      folder: 'daemon/worker/reply-lexicon.ts',
      reason:
        'the reply voice worker (a thread of the voice host child) reads the pinned lexicon and the model sounds file it was told the paths of (refused above 16 MiB and 1 MiB) and writes the small second lexicon beside it, whole and in place, at every load: sherpa-onnx reads lexicons by path only, and the daemon never holds either',
    },
    {
      pkg: 'voice',
      folder: 'daemon/worker/resting-threads.ts',
      reason:
        "an engine worker (a thread of the voice host child) writes two fixed lines of settings beside the native library it was told the path of, whole and in place, at every load: sherpa-onnx takes a session's settings only from a file it is named, and the daemon loads no engine",
    },
    {
      pkg: 'voice',
      folder: 'daemon/adapters/native-selftest.ts',
      reason:
        'the `voice` line of `fyd --check`: it stats and hashes the saved native engine files under the plugin state folder it is handed as TEXT (no port opens a file by path) and names this binary platform (process.platform), read-only, writing nothing, so that the check proves the engine loads from the COMPILED binary',
    },
  ];

/** A `.ts`/`.tsx` entry is one file, matched exactly; any other entry is a folder, matched by prefix. */
function matchesExemption(rel: string, entry: string): boolean {
  return /\.tsx?$/u.test(entry) ? rel === entry : rel.startsWith(entry);
}

export function bannedScope(pkg: WorkspacePackage, file: string): boolean {
  if (pkg.kind !== 'core' && pkg.kind !== 'plugin') return false;
  const rel = relative(pkg.dir, file).split(sep).join('/');
  if (OUTSIDE_THE_KERNEL.some(exempt => exempt.pkg === pkg.id && matchesExemption(rel, exempt.folder))) return false;
  const area = areaOf(pkg, file);
  return area !== 'tests' && area !== 'kernel-host' && area !== 'kernel-testing' && area !== 'generated';
}

export const check: Check = {
  name: 'banned-globals',
  summary: 'subsystems reach the world only through kernel ports',
  async run(ctx) {
    const ws = loadWorkspace(ctx.root);
    const findings: Finding[] = [];
    for (const pkg of ws.packages) {
      if (ctx.packageId !== undefined && pkg.id !== ctx.packageId) continue;
      for (const file of sourceFiles(pkg))
        if (bannedScope(pkg, file)) {
          const where = relative(ws.root, file).split(sep).join('/');
          const browser = areaOf(pkg, file) === 'app';
          findings.push(
            ...ctx.cache.get('banned-globals', file, `${where}\0${browser}`, () => bannedIn(file, where, browser)),
          );
        }
    }
    ctx.cache.flush();
    return findings;
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));

/**
 * The pane command of a PROTOCOL Codex ferret (`docs/reply-streaming.md`): one `codex app-server` in the ferret's own
 * pane, and the TUI joined to it with `--remote`, so the daemon's link can be a second client of the same server.
 *
 * Pure: strings in, strings out. It adds nothing of its own to the argv Codex is launched with. The argv is the ONE
 * `buildCodexLaunchArgv` builds (with `--remote` in it); the app-server is started with that argv's configuration
 * overrides (`-c key=value`, the only flags it takes), so the thread's model settings, permission, project trust, MCP
 * servers and the `ferretry` tools server are the very ones the TUI was launched with, from one builder and no second
 * copy.
 *
 * The values the script holds (the executable, the socket, every override) are quoted for POSIX `sh` one by one, and
 * nothing in the script text is built from anything else. The wait for the socket is bounded: when the server never
 * opens it, the pane says so and ends, and a launch is refused instead of hanging for ever.
 */
import { START_FILE_WORDS } from '../start-files.ts';

/** The folder, inside the ferret's own home, the server's socket and log live in (mode 0700). */
const APP_SERVER_FOLDER = 'fy';
/** The socket's own name inside {@link APP_SERVER_FOLDER}. */
const APP_SERVER_SOCKET = 'app.sock';
/** The server's own words (its stdout and stderr), kept out of the pane the TUI draws on. */
const APP_SERVER_LOG = 'app-server.log';
/** How often the socket is looked for, and how many looks at most: ten seconds in all. */
const APP_SERVER_WAIT_STEP_SECONDS = '0.1';
export const APP_SERVER_WAIT_LOOKS = 100;

/** The socket of the server a ferret's pane runs, for the ferret whose `CODEX_HOME` is `home`. */
export const appServerSocketPath = (home: string): string => `${home}/${APP_SERVER_FOLDER}/${APP_SERVER_SOCKET}`;

export const remoteAddress = (socket: string): string => `unix://${socket}`;

/** An inert POSIX shell literal: single-quoted, a single quote closed and reopened around itself. */
export function shellQuote(value: string): string {
  return `'${value.split("'").join(`'\\''`)}'`;
}

/** The spellings of the one flag the app-server shares with the TUI, which carry their value as the NEXT word. */
const OVERRIDE_FLAGS: ReadonlySet<string> = new Set(['-c', '--config']);

/**
 * The configuration overrides of a Codex argv, in order, each as the pair of words that spells it (`-c` then its value,
 * `--config` then its value, or the one-word `--config=value` / `-ckey=value`). Nothing else: the TUI's own flags (`--model`, the
 * permission switches, `--add-dir`, `--no-alt-screen`) are not the server's. The executable (index 0) and a `resume
 * <id>` are never read as one.
 */
export function configOverrides(argv: readonly string[]): readonly string[] {
  const kept: string[] = [];
  for (let at = 1; at < argv.length; at += 1) {
    const word = argv[at] as string;
    if (OVERRIDE_FLAGS.has(word) && at + 1 < argv.length) {
      kept.push(word, argv[at + 1] as string);
      at += 1;
    } else if (word.startsWith('--config=') || (word.startsWith('-c') && word.length > 2)) kept.push(word);
  }
  return kept;
}

/** Remote TUIs refuse workspace roots and, on resume, permission overrides. The server retains both. */
export function protocolWorkspaceArguments(
  argv: readonly string[],
  configuredRoots: unknown = [],
): {
  readonly argv: readonly string[];
  readonly roots: readonly string[];
} {
  const rootsOf = (value: unknown): string[] => {
    if (!Array.isArray(value) || !value.every(root => typeof root === 'string'))
      throw new Error('Codex workspace writable_roots must be an array of paths');
    return value;
  };
  let roots = rootsOf(configuredRoots);
  const additions: string[] = [];
  const kept: string[] = [];
  const resuming = argv[1] === 'resume';
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at] as string;
    if (resuming && /^(?:--ask-for-approval|--sandbox)(?:=|$)/u.test(word)) {
      if (!word.includes('=')) at++;
      continue;
    }
    if (word === '--add-dir') {
      const path = argv[++at];
      if (path === undefined) throw new Error('Codex --add-dir needs a path');
      additions.push(path);
      continue;
    }
    if (word.startsWith('--add-dir=')) {
      additions.push(word.slice('--add-dir='.length));
      continue;
    }
    const paired = OVERRIDE_FLAGS.has(word);
    const assignment = paired
      ? argv[at + 1]
      : word.startsWith('--config=')
        ? word.slice('--config='.length)
        : word.startsWith('-c') && word.length > 2
          ? word.slice(2).replace(/^=/u, '')
          : undefined;
    const key = assignment?.split('=', 1)[0]?.replace(/["'\s]/gu, '');
    if (resuming && (key === 'approval_policy' || key === 'sandbox_mode')) {
      if (paired) at++;
      continue;
    }
    if (key === 'sandbox_workspace_write.writable_roots' || key === 'sandbox_workspace_write') {
      const parsed = Bun.TOML.parse(assignment as string) as { sandbox_workspace_write: { writable_roots?: unknown } };
      const declared = parsed.sandbox_workspace_write.writable_roots;
      if (declared !== undefined) {
        roots = rootsOf(declared);
        if (paired) at++;
        continue;
      }
    }
    kept.push(word);
    if (paired && assignment !== undefined) kept.push(argv[++at] as string);
  }
  return { argv: kept, roots: [...new Set([...roots, ...additions])] };
}

/**
 * The `sh` script that runs a protocol launch (`harness/parts/pane-script.ts` puts it in a file and starts that). It
 * starts the app-server in the background with its output in a log file, waits at most {@link APP_SERVER_WAIT_LOOKS}
 * looks for its socket, then supervises the TUI and server as children. Exit or HUP terminates both, with KILL after one
 * second. A live socket is never unlinked; a bounded proxy probe must fail before a stale socket is removed.
 *
 * It is ONE brace group: `sh` reads a file piece by piece while it runs it, so without the braces a change to the file
 * would change a ferret that is already running. A group is read to its end before its first command.
 *
 * `argv` is the TUI's whole argv, the executable first.
 */
export function protocolPaneScript(input: {
  readonly argv: readonly string[];
  readonly home: string;
  /** Original argv, before removing workspace flags the remote TUI refuses. */
  readonly serverArgv?: readonly string[];
  /** Configuration the SERVER alone takes (`-c key=value` pairs), after the ones the TUI argv carries. */
  readonly serverOverrides?: readonly string[];
  /** The `sh` lines of `startFileLines` (already quoted), put before the server starts: its commands then start with Ferretry's own shell start files. Absent: nothing. */
  readonly startFiles?: readonly string[];
  /** How many looks for the socket, one {@link APP_SERVER_WAIT_STEP_SECONDS} apart. Absent: {@link APP_SERVER_WAIT_LOOKS}. */
  readonly looks?: number;
}): string {
  const { argv, home, serverArgv = argv, serverOverrides = [], looks = APP_SERVER_WAIT_LOOKS, startFiles = [] } = input;
  const executable = argv[0] as string;
  const socket = appServerSocketPath(home);
  const folder = `${home}/${APP_SERVER_FOLDER}`;
  const q = shellQuote;
  return [
    '{',
    // A shell trace would print the environment into the pane.
    'set +x',
    // The pane's terminal, kept for the TUI. POSIX gives a background command /dev/null as stdin before its own redirections, so
    // `<&0` there hands dash's /dev/null back (bash keeps the terminal) and Codex ends: "stdin is not a terminal".
    'exec 3<&0',
    ...startFiles,
    `mkdir -p ${q(folder)} && chmod 700 ${q(folder)} || exit 1`,
    // Probe through Codex itself. EOF closes a successful proxy; a bounded probe that hangs is treated as live.
    `if [ -S ${q(socket)} ]; then`,
    `  ${q(executable)} app-server proxy --sock ${q(socket)} </dev/null >/dev/null 2>&1 &`,
    '  fy_probe=$!',
    '  (sleep 1; kill -KILL "$fy_probe" 2>/dev/null) &',
    '  fy_guard=$!',
    '  wait "$fy_probe"; fy_probe_status=$?',
    '  kill "$fy_guard" 2>/dev/null; wait "$fy_guard" 2>/dev/null',
    '  if [ "$fy_probe_status" -eq 0 ] || [ "$fy_probe_status" -ge 128 ]; then',
    "    echo 'codex app-server socket is still live; refusing to replace it' >&2",
    '    exit 1',
    '  fi',
    'fi',
    `rm -f ${q(socket)}`,
    [
      q(executable),
      'app-server',
      '--listen',
      q(remoteAddress(socket)),
      ...[...configOverrides(serverArgv), ...serverOverrides].map(q),
      ...(startFiles.length === 0 ? [] : [START_FILE_WORDS]),
      `</dev/null 3<&- >>${q(`${folder}/${APP_SERVER_LOG}`)} 2>&1 &`,
    ].join(' '),
    'fy_app=$!',
    'fy_tui=',
    'fy_cleanup() {',
    '  trap "" HUP INT TERM',
    '  kill -TERM "$fy_app" 2>/dev/null',
    '  [ -z "$fy_tui" ] || kill -TERM "$fy_tui" 2>/dev/null',
    '  fy_grace=0',
    '  while kill -0 "$fy_app" 2>/dev/null || { [ -n "$fy_tui" ] && kill -0 "$fy_tui" 2>/dev/null; }; do',
    '    fy_grace=$((fy_grace + 1))',
    '    [ "$fy_grace" -le 10 ] || break',
    '    sleep 0.1',
    '  done',
    '  kill -KILL "$fy_app" 2>/dev/null',
    '  [ -z "$fy_tui" ] || kill -KILL "$fy_tui" 2>/dev/null',
    '  wait "$fy_app" 2>/dev/null',
    '  [ -z "$fy_tui" ] || wait "$fy_tui" 2>/dev/null',
    '}',
    'trap fy_cleanup EXIT',
    "trap 'exit 129' HUP",
    "trap 'exit 130' INT",
    "trap 'exit 143' TERM",
    'fy_looks=0',
    `while [ ! -S ${q(socket)} ]; do`,
    '  fy_looks=$((fy_looks + 1))',
    `  if [ "$fy_looks" -gt ${String(looks)} ] || ! kill -0 "$fy_app" 2>/dev/null; then`,
    "    echo 'codex app-server did not open its socket; this ferret was not started' >&2",
    `    tail -n 5 ${q(`${folder}/${APP_SERVER_LOG}`)} >&2 2>/dev/null`,
    '    kill "$fy_app" 2>/dev/null',
    '    exit 1',
    '  fi',
    `  sleep ${APP_SERVER_WAIT_STEP_SECONDS}`,
    'done',
    `${argv.map(q).join(' ')} <&3 3<&- &`,
    'fy_tui=$!',
    'wait "$fy_tui"',
    'fy_status=$?',
    'exit "$fy_status"',
    '}',
    '',
  ].join('\n');
}

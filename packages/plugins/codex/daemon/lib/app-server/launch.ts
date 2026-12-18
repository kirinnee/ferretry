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
 * `--config` then its value, or the one-word `--config=value`). Nothing else: the TUI's own flags (`--model`, the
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
    } else if (word.startsWith('--config=')) kept.push(word);
  }
  return kept;
}

/**
 * The words that run a protocol launch, to follow the `env` (and the pinned `PATH` prefix) a launch is wrapped in:
 * `sh -c <script>`. The script starts the app-server in the background with its output in a log file, waits at most
 * {@link APP_SERVER_WAIT_LOOKS} looks for its socket, and then `exec`s the TUI (the argv it was given, `--remote` in it)
 * in the same process, so the pane's one pid is the TUI's and the server is its child: ending the pane ends both.
 *
 * `argv` is the TUI's whole argv, the executable first.
 */
export function protocolPaneCommand(input: {
  readonly argv: readonly string[];
  readonly home: string;
  /** Configuration the SERVER alone takes (`-c key=value` pairs), after the ones the TUI argv carries. */
  readonly serverOverrides?: readonly string[];
  /** How many looks for the socket, one {@link APP_SERVER_WAIT_STEP_SECONDS} apart. Absent: {@link APP_SERVER_WAIT_LOOKS}. */
  readonly looks?: number;
}): readonly string[] {
  const { argv, home, serverOverrides = [], looks = APP_SERVER_WAIT_LOOKS } = input;
  const executable = argv[0] as string;
  const socket = appServerSocketPath(home);
  const folder = `${home}/${APP_SERVER_FOLDER}`;
  const q = shellQuote;
  const script = [
    // A shell trace would print the environment into the pane.
    'set +x',
    `mkdir -p ${q(folder)} && chmod 700 ${q(folder)} || exit 1`,
    // A socket an earlier server left must never read as this one's.
    `rm -f ${q(socket)}`,
    [
      q(executable),
      'app-server',
      '--listen',
      q(remoteAddress(socket)),
      ...[...configOverrides(argv), ...serverOverrides].map(q),
      `</dev/null >>${q(`${folder}/${APP_SERVER_LOG}`)} 2>&1 &`,
    ].join(' '),
    'fy_app=$!',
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
    `exec ${argv.map(q).join(' ')}`,
  ].join('\n');
  return ['sh', '-c', script];
}

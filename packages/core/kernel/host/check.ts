import { connect } from 'node:net';
import { DAEMON_RUN_FILE, DaemonRunSchema } from '../contract/run.ts';
import { decideHome } from '../contract/home.ts';
import type { HostFs } from './adapters/node-fs.ts';
import { probeHome } from './home.ts';
import { overlayCheckLines, unpinnableFolders } from './fence-overlay.ts';

/** The exit codes `--help` documents: the address is held by something else / by another of this daemon. */
const EXIT_FOREIGN_HOLDER = 69;
const EXIT_ALREADY_SERVING = 78;
/** The exit code `--help` documents for a check whose home and address are fine but a checked part reported a problem. */
export const EXIT_CHECK_FAILED = 1;

/**
 * Whether a printed line is a failure: the kernel's own `! …` lines, and a labelled line whose text (from the kernel's
 * 13th column) starts with `!`, which is how every preflight, selftest, worker, receipts and plugins failure is printed.
 */
const isFailureLine = (line: string): boolean => line.startsWith('!') || line.slice(13).startsWith('!');

/**
 * What a connection attempt at the address found: nothing listening (`free`), something answering or resetting
 * (`held`), or an address this machine cannot reach at all (`unusable`: a mistyped host, no route, no permission).
 * A connection attempt is not a change to this machine.
 */
export type AddressState = 'free' | 'held' | 'unusable';
export type AddressProbe = (host: string, port: number) => Promise<AddressState>;

/** Error codes that mean the address itself cannot be used from here, as opposed to something holding it. */
const UNUSABLE_ADDRESS_CODES: ReadonlySet<string> = new Set([
  'EADDRNOTAVAIL',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EACCES',
  'EPERM',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_NONAME',
]);

/** Classifies a connect error: refused = free, address-class = unusable, reset or anything else = held. */
export const classifyConnectError = (code: string | undefined): AddressState =>
  code === 'ECONNREFUSED' ? 'free' : code !== undefined && UNUSABLE_ADDRESS_CODES.has(code) ? 'unusable' : 'held';

export interface CheckOptions {
  readonly fs: HostFs;
  readonly home: string;
  readonly host: string;
  readonly port: number;
  readonly daemonName: string;
  readonly probe: AddressProbe;
  /** Whether a process exists; `process.kill(pid, 0)` in the real world. */
  readonly alive: (pid: number) => boolean;
  readonly say: (line: string) => void;
  /**
   * What the plugins add after the home and address lines: preflights, selftests, workers (`check-plugins.ts`). It is
   * told the verdict already printed, so the host can arm its exit with that code before any plugin code runs.
   */
  readonly plugins?: (say: (line: string) => void, verdict: number) => Promise<void>;
}

export const tcpProbe: AddressProbe = (host, port) =>
  new Promise(resolve => {
    const socket = connect({ host, port, timeout: 1500 });
    socket.once('connect', () => (socket.destroy(), resolve('held')));
    socket.once('timeout', () => (socket.destroy(), resolve('held')));
    socket.once('error', error => resolve(classifyConnectError((error as NodeJS.ErrnoException).code)));
  });

export const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * `--check` (R689): the home and address lines, then whatever the plugins add (preflights, selftests, workers). Every
 * check runs and every failure is printed. The exit code is the home and address verdict when that failed, else
 * {@link EXIT_CHECK_FAILED} when any later line failed (`! …`), else 0 — so a 0 means nothing reported a problem.
 */
export async function checkHost(options: CheckOptions): Promise<number> {
  const exit = await checkAddress(options);
  let failed = false;
  const say = (line: string): void => {
    if (isFailureLine(line)) failed = true;
    options.say(line);
  };
  // Read only (a `statfs` and a few `lstat`s), and through the wrapping `say` so its `!` line fails the check.
  if (
    await options.fs.lstat(options.home).then(
      info => info?.kind === 'directory',
      () => false,
    )
  )
    for (const line of overlayCheckLines(await unpinnableFolders(options.fs, options.home))) say(line);
  await options.plugins?.(say, exit);
  return exit !== 0 ? exit : failed ? EXIT_CHECK_FAILED : 0;
}

/**
 * Whether this daemon would start, saying what it found. It READS the state home and PROBES the address — it creates,
 * locks and binds nothing, so the home is untouched and the port stays free. Returns the exit code: 0 would start, 69 a
 * foreign holder, 78 another daemon / a refused home.
 */
async function checkAddress(options: CheckOptions): Promise<number> {
  const { fs, home, say } = options;
  say(`state home   ${home}`);
  const decision = decideHome(home, await probeHome(fs, home));
  let exit = 0;
  if (decision.kind === 'refuse') {
    say(`! ${decision.sentence}`);
    exit = EXIT_ALREADY_SERVING;
  } else {
    say(
      decision.kind === 'create'
        ? '             (not set up yet — this daemon would create it)'
        : '             (a Ferretry home — this daemon would use it)',
    );
  }
  const owner = decision.kind === 'start' ? await recordedOwner(fs, home, options.alive) : undefined;
  if (options.port === 0) {
    say('address      the operating system will assign the port when this daemon starts, and it is then recorded');
    return exit;
  }
  const where = `${options.host}:${options.port}`;
  const state = await options.probe(options.host, options.port);
  if (state === 'free') {
    say(`address      ${where}  (free — this daemon would bind it)`);
    return exit;
  }
  if (state === 'unusable') {
    say(`address      ${where}  (cannot be used from this machine)`);
    say(`! ${options.host} cannot be reached from this machine. Check --host, or choose another with --host.`);
    return Math.max(exit, EXIT_ALREADY_SERVING);
  }
  if (owner !== undefined && owner.port === options.port) {
    say(`address      ${where}  (taken — another ${options.daemonName}, pid ${owner.pid})`);
    say(
      `! Another ${options.daemonName} already serves ${where}. Stop it with \`fy daemon stop\`, or choose another port with --port.`,
    );
    return Math.max(exit, EXIT_ALREADY_SERVING);
  }
  say(`address      ${where}  (taken — by something that is not a ${options.daemonName})`);
  say(`! Something that is not a ${options.daemonName} holds ${where}. Stop it, or choose another port with --port.`);
  return Math.max(exit, EXIT_FOREIGN_HOLDER);
}

async function recordedOwner(
  fs: HostFs,
  home: string,
  alive: (pid: number) => boolean,
): Promise<{ readonly pid: number; readonly port: number } | undefined> {
  try {
    const parsed = DaemonRunSchema.safeParse(JSON.parse(await fs.readText(`${home}/${DAEMON_RUN_FILE}`)));
    return parsed.success && alive(parsed.data.pid) ? { pid: parsed.data.pid, port: parsed.data.port } : undefined;
  } catch {
    return undefined;
  }
}

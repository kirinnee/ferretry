/**
 * Where a client on this machine dials the daemon, and what counts as this machine (P89, P90, S57).
 * The loopback rule is copied from today's `protocol/address.ts`, whole-domain rule intact; the recorded bind is the
 * kernel's run record (`DAEMON_RUN_FILE`), read through the kernel's own schema and address function.
 */
import {
  type DaemonRun,
  DaemonRunSchema,
  NO_DAEMON_FOR_HOME_CODE,
  recordedBindAddress,
} from '@ferretry/kernel/contract';
import { ShellError } from './errors.ts';

/** Whether `FY_URL` names the daemon: then the address is that one, whatever home this `fy` resolved. */
export const daemonUrlPinned = (environment: { readonly FY_URL?: string | undefined }): boolean =>
  (environment.FY_URL?.trim() ?? '') !== '';

/** Loopback, never a routable interface: a daemon binds the machine it runs on and nothing else. */
const LOOPBACK = '127.0.0.1';
/** The host a daemon binds when its operator has named none: the same as `DEFAULT_HOST` in the kernel's `host/settings.ts`. */
export const DEFAULT_DAEMON_HOST = LOOPBACK;
/** The port a daemon binds when its operator has named none: the same number as `DEFAULT_PORT` in the kernel's `host/fyd.ts`. */
export const DEFAULT_DAEMON_PORT = 7457;

const LOOPBACK_IPV4_BLOCK = /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/u;
const IPV6_GROUP = /^[0-9a-f]{1,4}$/u;
const IPV6_GROUP_COUNT = 8;

function bareHost(host: string): string {
  const lowered = host.trim().toLowerCase();
  return lowered.startsWith('[') && lowered.endsWith(']') ? lowered.slice(1, -1) : lowered;
}

function ipv6GroupsOf(half: string): readonly number[] | undefined {
  if (half === '') return [];
  const groups = half.split(':').map(group => (IPV6_GROUP.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  return groups.some(Number.isNaN) ? undefined : groups;
}

/** The eight groups of an IPv6 spelling, or `undefined` when the host is not one. `::`, `::0` and the long form agree. */
function ipv6Groups(host: string): readonly number[] | undefined {
  if (!host.includes(':')) return undefined;
  const halves = host.split('::');
  if (halves.length > 2) return undefined;
  const head = ipv6GroupsOf(halves[0] ?? '');
  const tail = ipv6GroupsOf(halves[1] ?? '');
  if (head === undefined || tail === undefined) return undefined;
  if (halves.length === 1) return head.length === IPV6_GROUP_COUNT ? head : undefined;
  const elided = IPV6_GROUP_COUNT - head.length - tail.length;
  return elided < 1 ? undefined : [...head, ...new Array<number>(elided).fill(0), ...tail];
}

/** A host spelling as an operator writes one: names included. All of `127.0.0.0/8`, `::1`, `*.localhost`. */
export function isLoopbackHost(host: string): boolean {
  const bare = bareHost(host);
  if (bare === 'localhost' || bare.endsWith('.localhost')) return true;
  if (LOOPBACK_IPV4_BLOCK.test(bare)) return true;
  const groups = ipv6Groups(bare);
  if (groups === undefined) return false;
  return groups.every((group, index) => group === (index === IPV6_GROUP_COUNT - 1 ? 1 : 0));
}

export const DEFAULT_DAEMON_URL = recordedBindAddress({ host: LOOPBACK, port: DEFAULT_DAEMON_PORT });

/**
 * Whether a daemon URL names this machine and may therefore be sent a locally minted credential. Decided from the
 * URL, never from whether `FY_URL` was set. A URL that will not parse is not loopback: guessing wrong in that
 * direction sends a credential off this machine.
 */
export function isLocalDaemonUrl(url: string): boolean {
  try {
    return isLoopbackHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The daemon's run record (`run/daemon.json`), or `undefined` when there is none this client can read. Tolerant by
 * design: an unreadable record leaves the client on the well-known default, which fails by reporting the daemon away.
 */
export function parseDaemonRun(documentText: string | undefined): DaemonRun | undefined {
  if (documentText === undefined) return undefined;
  try {
    const parsed = DaemonRunSchema.safeParse(JSON.parse(documentText));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** A home the operator NAMED (`FY_HOME`), and the command that starts its daemon, spelled with this binary's own name. */
export interface NamedHome {
  readonly home: string;
  readonly startCommand: string;
  /** Present, and true, in a ferret's own pane: it is never told to start a daemon or to name another address. */
  readonly ferret?: true;
}

/**
 * An operator pointed `fy` at a home (`FY_HOME`) whose daemon has recorded nothing and whose configuration names no
 * port. The well-known 7457 is some OTHER home's daemon (on a shared machine, the owner's), so nothing is dialled.
 */
export class NoDaemonForHome extends ShellError {
  /** Read by the restart wait through the kernel's `classifyUnreachable`: a home with no recorded address is a daemon that is away, so it is waited for. */
  readonly code = NO_DAEMON_FOR_HOME_CODE;
  /**
   * `startCommand` is the real verb (`fy daemon start`, the binary taken from identity), never a spelling of ours. A
   * ferret (`ferret`) is told only what is wrong and to tell its lead or the owner: the daemon is not its to start.
   */
  constructor(
    readonly home: string,
    startCommand: string,
    ferret = false,
  ) {
    super(
      ferret
        ? `no address is recorded for ${home}: its daemon may still be starting; try again in a moment. Tell your lead or the owner.`
        : `no daemon running for ${home}: it has not recorded an address (it may still be starting), and its configuration names no port; start this home's daemon with \`${startCommand}\`, or set FY_URL to name one`,
    );
    this.name = 'NoDaemonForHome';
  }
}

/**
 * An explicit `FY_URL` wins outright (P90); then the bind the daemon recorded, through the kernel's own
 * {@link recordedBindAddress} so client and daemon cannot disagree (P89); then the port the home's own configuration
 * names (`homePort`, from the kernel's `homePortOf`: where this home's daemon WILL bind, so a client looking before
 * any record exists never lands on another home's daemon at 7457).
 *
 * With none of those: a client of the DEFAULT home gets the well-known default (that home's daemon is the one that
 * binds it), but a client pointed at a home by `explicitHome` (`FY_HOME`; see `explicitHome` in `home.ts`) gets
 * {@link NoDaemonForHome}, because the well-known port is not that home's.
 */
export function resolveDaemonUrl(
  explicitUrl: string,
  run: DaemonRun | undefined,
  homePort?: number,
  explicitHome?: NamedHome,
): string {
  if (explicitUrl.trim() !== '') return explicitUrl.trim();
  if (run !== undefined) return recordedBindAddress(run);
  // A configured 0 asks the OS for a port: there is nothing to dial until the daemon records the one it got. Dial the
  // port that cannot answer, never 7457, which is another home's daemon.
  if (homePort !== undefined) return recordedBindAddress({ host: LOOPBACK, port: homePort });
  if (explicitHome !== undefined)
    throw new NoDaemonForHome(explicitHome.home, explicitHome.startCommand, explicitHome.ferret === true);
  return DEFAULT_DAEMON_URL;
}

/**
 * The address `read` finds, or the {@link NoDaemonForHome} that says there is none: a named home whose daemon is away
 * is an answer the caller acts on (launch it, wait for it), not a failure. Any other error still propagates.
 */
export async function addressOrAbsence(read: () => Promise<string>): Promise<string | NoDaemonForHome> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof NoDaemonForHome) return error;
    throw error;
  }
}

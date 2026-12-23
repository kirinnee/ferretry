/**
 * WHAT A TRANSPORT ERROR SAYS ABOUT THE DAEMON BEING AWAY. One table, owned here, read by the client's restart wait
 * (`packages/cli/src/lib/restart.ts`) and by a verb that must tell "the daemon is not there" from "the daemon said no"
 * (`fy wait`). A REFUSED connection never reached the daemon; a DROPPED one may have been applied. Anything else (a
 * timeout, an abort, an HTTP answer) is neither.
 */

/** The `code` of an error for a home whose daemon has recorded no address yet (stopped, or still starting). */
export const NO_DAEMON_FOR_HOME_CODE = 'NoDaemonForHome';

/** The `code` of the error a daemon's "still starting" answer (`503 daemon_starting`) becomes. */
export const DAEMON_STARTING_ERROR = 'DaemonStarting';

export type Unreachable = 'refused' | 'dropped';

const REFUSED_CODES: ReadonlySet<string> = new Set([
  DAEMON_STARTING_ERROR,
  'ConnectionRefused',
  'FailedToOpenSocket',
  'ECONNREFUSED',
  'ENOENT',
  // Nothing was dialled, so sending again is sending once.
  NO_DAEMON_FOR_HOME_CODE,
]);
const DROPPED_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ConnectionClosed',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
]);

const codeOf = (error: unknown): unknown => {
  if (typeof error !== 'object' || error === null) return undefined;
  const own = (error as { code?: unknown }).code;
  return own !== undefined ? own : codeOf((error as { cause?: unknown }).cause);
};

/** Whether a transport error is the daemon being away, and which way. Everything else (a timeout, an abort) is not. */
export function classifyUnreachable(error: unknown): Unreachable | undefined {
  const code = codeOf(error);
  if (typeof code !== 'string') return undefined;
  if (REFUSED_CODES.has(code)) return 'refused';
  if (DROPPED_CODES.has(code)) return 'dropped';
  return undefined;
}

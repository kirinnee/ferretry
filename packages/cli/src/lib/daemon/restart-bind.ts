/**
 * WHERE A RESTARTED DAEMON BINDS, decided before the old one is stopped. Pure.
 *
 * The daemon decides its own port as `--port`, then `FY_PORT`, then the home's `connections.yaml` `direct.port`, then 7457
 * (`resolveSettings`). A daemon `fy` starts directly is handed none of the first two, so a daemon somebody started with
 * `FY_PORT=7873` came back on 7457 and, when another daemon held that, died: the home was left without a daemon.
 *
 * The rule here is: the port the restart is TOLD (`FY_PORT` in the shell that runs it), then the port the home's
 * configuration names (in effect, not held), then the port the old daemon really had (its run record), then the
 * daemon's own default. Only a choice the daemon would NOT make by itself is handed on, so every other start stays as it
 * was. The port goes as `--port`, never as `FY_PORT` in the new daemon's environment: a flag cannot be inherited by
 * anything the daemon starts, and every `fyd` that can be rolled back to (v4.99 on, the v5 kernel since 2026-11-07) knows it.
 * Only the shell's own `FY_PORT` of `0` or of something that is not a port (which `--port` refuses) is passed on as it
 * is: that variable is the restarting shell's own choice, and the daemon's children are given only `PATH`, `HOME` and
 * their named tool and manager variables, never an `FY_*` one (`fyd.ts` `childEnv`).
 *
 * The host is the old daemon's recorded bind, handed on (`--host`) only when it is not the daemon's own default. The
 * configuration's `direct.host` is advertised, never bound, so it has no say here.
 */
import { HOME_PORT_KEY } from '@ferretry/kernel/contract/home-port';
import { DEFAULT_DAEMON_HOST, DEFAULT_DAEMON_PORT } from '../address.ts';

/** What the restart can know before it stops anything. */
export interface RestartFacts {
  /** `FY_PORT` as the restarting shell has it, untouched. */
  readonly shellPort: string | undefined;
  /** The port `connections.yaml` has in effect (`0` asks the OS), or none. */
  readonly homePort: number | undefined;
  /** The bind of the daemon that answers now (its run record), or none when nothing answers. */
  readonly recorded: { readonly host: string; readonly port: number; readonly pid: number } | undefined;
}

/** What named the port the new daemon binds, in words a person can act on. */
type PortSource = 'FY_PORT in this shell' | typeof HOME_PORT_KEY | 'the running daemon' | 'the default';

export interface RestartBind {
  /** The port the new daemon will bind, when it can be known (not for `0` or an unreadable `FY_PORT`). */
  readonly port: { readonly value: number; readonly source: PortSource } | undefined;
  /** The host the new daemon will bind. */
  readonly host: string;
  /** Added to the new daemon's environment: only the shell's own `FY_PORT` when it is `0` or not a port. */
  readonly environment: Readonly<Record<string, string>>;
  /** Added to its command line: `--port` and `--host`, each only when the daemon would not choose that value itself. */
  readonly argv: readonly string[];
  /** The old daemon's port, when this restart moves to another. */
  readonly movesFrom: number | undefined;
  /** Why this restart must not begin (a shell `FY_PORT` that is no port), said before anything is stopped. */
  readonly refusal: string | undefined;
}

const isPort = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= 65_535;

export function decideRestartBind(facts: RestartFacts): RestartBind {
  const host = facts.recorded?.host ?? DEFAULT_DAEMON_HOST;
  const own = facts.homePort ?? DEFAULT_DAEMON_PORT;
  const shell = facts.shellPort?.trim() ?? '';
  const shellNumber = shell === '' ? undefined : Number(shell);
  let port: RestartBind['port'];
  let environment: Record<string, string> = {};
  let refusal: string | undefined;
  if (shellNumber !== undefined && !isPort(shellNumber)) {
    // `0` asks the OS for a free port, which `--port` cannot say: it is passed on as the shell has it. Anything else that
    // is no port would kill the new daemon after the old one is gone, so it is refused first.
    if (shellNumber === 0) environment = { FY_PORT: shell };
    else
      refusal = `FY_PORT ${JSON.stringify(shell)} is not a port number (1 to 65535, or 0 for any free port), so nothing was changed`;
  } else if (shellNumber !== undefined) {
    port = { value: shellNumber, source: 'FY_PORT in this shell' };
  } else if (facts.homePort !== undefined) {
    port = facts.homePort === 0 ? undefined : { value: facts.homePort, source: HOME_PORT_KEY };
  } else if (facts.recorded !== undefined) {
    port = { value: facts.recorded.port, source: 'the running daemon' };
  }
  const argv = [
    ...(port !== undefined && port.value !== own ? ['--port', String(port.value)] : []),
    ...(host === DEFAULT_DAEMON_HOST ? [] : ['--host', host]),
  ];
  const old = facts.recorded?.port;
  return {
    port,
    host,
    environment,
    argv,
    movesFrom: old !== undefined && port !== undefined && port.value !== old ? old : undefined,
    refusal,
  };
}

/**
 * {@link decideRestartBind} for a daemon that answers now as `answeringPid`. The recorded bind counts only when it is
 * that daemon's own (same pid): a record left by a daemon that crashed says nothing about the one being restarted.
 */
export function restartBindOf(facts: RestartFacts, answeringPid: number | undefined): RestartBind {
  const recorded = answeringPid !== undefined && facts.recorded?.pid === answeringPid ? facts.recorded : undefined;
  return decideRestartBind({ ...facts, recorded });
}

/** The one line a restart that moves the port says, before anything is stopped. */
export function movedPortLine(daemon: string, bind: RestartBind): string | undefined {
  if (bind.movesFrom === undefined || bind.port === undefined) return undefined;
  return `${daemon} port ${String(bind.movesFrom)} -> ${String(bind.port.value)} (named by ${bind.port.source})`;
}

/** The refusal when the port a restart moves to is already taken: said before anything is stopped. */
export function portTakenSentence(daemon: string, bind: RestartBind): string {
  const wanted = bind.port;
  return (
    `port ${String(wanted?.value)} (named by ${wanted?.source}) is already in use by another process, so ` +
    `nothing was changed: ${daemon} keeps running on port ${String(bind.movesFrom)}`
  );
}

/**
 * Why a new daemon died, from what it wrote to the log AFTER this start began. Only the one reason this restart can
 * act on is read out (a taken port); the log's other words are never copied, because a log may hold a credential.
 */
export function startupFailureReason(
  logText: string | undefined,
  wanted: number | undefined,
): { readonly port: number | undefined; readonly sentence: string } | undefined {
  if (logText === undefined) return undefined;
  if (!/Is port \d+ in use|EADDRINUSE/u.test(logText)) return undefined;
  const named = [...logText.matchAll(/Is port (\d+) in use/gu)].at(-1)?.[1];
  const port = named === undefined ? wanted : Number(named);
  return {
    port,
    sentence: `port ${port === undefined ? 'it was told to use' : String(port)} is already in use by another process`,
  };
}

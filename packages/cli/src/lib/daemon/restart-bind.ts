/**
 * WHERE A RESTARTED DAEMON BINDS, decided before the old one is stopped. Pure.
 *
 * The daemon decides its own port as `--port`, then `FY_PORT`, then the home's `connections.yaml` `direct.port`, then 7457
 * (`resolveSettings`). A daemon `fy` starts directly is handed none of the first two, so a daemon somebody started with
 * `FY_PORT=7873` came back on 7457 and, when another daemon held that, died: the home was left without a daemon.
 *
 * The rule here is: the port the restart is TOLD (`FY_PORT` in the shell that runs it), then the port the home's
 * configuration names (in effect, not held), then the port the old daemon really had (its run record). When any of them
 * is known the new daemon is handed it, ALWAYS, as `--port`: the CLI does not guess what `fyd` would have chosen by
 * itself, because `fyd` judges that from the file on disk first and this side cannot read it the same way. Only when none is
 * known (nothing was running) is the daemon left to its own default. The port goes as `--port`, never as `FY_PORT` in
 * the new daemon's environment: a flag cannot be inherited by anything the daemon starts, and every `fyd` that can be
 * rolled back to (v4.99 on, the v5 kernel since 2026-11-07) knows it.
 *
 * `FY_PORT=0` (any free port) is the one choice a flag cannot say: every `--port` parser refuses 0, so it is passed on in
 * the environment as the restarting shell has it, and the real port is said once the daemon runs. A blank `FY_PORT` is not
 * set. One that is no port is refused before anything is stopped.
 *
 * The host is the old daemon's recorded bind, handed on (`--host`) only when it is not the daemon's own default (the
 * daemon's host default is one fixed address, so there is nothing to doubt). The configuration's `direct.host` is
 * advertised, never bound, so it has no say here.
 */
import { HOME_PORT_KEY } from '@ferretry/kernel/contract/home-port';
import { DEFAULT_DAEMON_HOST } from '../address.ts';

/** The bind a running daemon recorded in its home's run record. */
export interface RecordedBind {
  readonly host: string;
  readonly port: number;
  readonly pid: number;
}

/** What the restart can know before it stops anything. */
export interface RestartFacts {
  /** `FY_PORT` as the restarting shell has it, untouched. */
  readonly shellPort: string | undefined;
  /** The port `connections.yaml` has in effect (`0` asks the OS), or none. */
  readonly homePort: number | undefined;
  /** The bind of the daemon that answers now (its run record), or none when nothing answers. */
  readonly recorded: RecordedBind | undefined;
}

/** What named the port the new daemon binds, in words a person can act on. */
type PortSource =
  | 'FY_PORT in this shell'
  | typeof HOME_PORT_KEY
  | 'the running daemon'
  | 'the daemon this update replaced';

export interface RestartBind {
  /** The port the new daemon will bind, when it can be known (not for `0`, a blank or an unreadable `FY_PORT`). */
  readonly port: { readonly value: number; readonly source: PortSource } | undefined;
  /** The host the new daemon will bind. */
  readonly host: string;
  /** Added to the new daemon's environment: only the shell's own `FY_PORT` when it is `0`. */
  readonly environment: Readonly<Record<string, string>>;
  /** Added to its command line: `--port` whenever the port is known, `--host` when it is not the daemon's own default. */
  readonly argv: readonly string[];
  /** The old daemon's port, when this restart moves to another. */
  readonly movesFrom: number | undefined;
  /** Why this restart must not begin (a shell `FY_PORT` that is no port), said before anything is stopped. */
  readonly refusal: string | undefined;
}

const isPort = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= 65_535;

export function decideRestartBind(facts: RestartFacts): RestartBind {
  const host = facts.recorded?.host ?? DEFAULT_DAEMON_HOST;
  const shell = facts.shellPort?.trim() ?? '';
  const shellNumber = shell === '' ? undefined : Number(shell);
  let port: RestartBind['port'];
  let environment: Record<string, string> = {};
  let refusal: string | undefined;
  if (shellNumber !== undefined && !isPort(shellNumber)) {
    // WHY AN ENVIRONMENT VARIABLE HERE AND NOWHERE ELSE: `0` means "any free port", which no `--port` parser (this
    // kernel's, v4.99's) accepts, so the shell's own `FY_PORT=0` can only go on as the variable it already is.
    // Anything else that is no port would kill the new daemon after the old one is gone, so it is refused first.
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
    ...(port === undefined ? [] : ['--port', String(port.value)]),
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
 * With no such daemon there is no port to keep, so the configured one is not named either: the record of what is in effect
 * can be older than the file, and `fyd` reads the file itself.
 */
export function restartBindOf(facts: RestartFacts, answeringPid: number | undefined): RestartBind {
  const recorded = answeringPid !== undefined && facts.recorded?.pid === answeringPid ? facts.recorded : undefined;
  return decideRestartBind({ ...facts, recorded, homePort: recorded === undefined ? undefined : facts.homePort });
}

/** The bind of the daemon an update found running, or none when it cannot be proved to be that daemon's own. */
export function incumbentBindOf(facts: RestartFacts, answeringPid: number | undefined): RecordedBind | undefined {
  return answeringPid !== undefined && facts.recorded?.pid === answeringPid ? facts.recorded : undefined;
}

/** The label the way back gives its port: the address came from the daemon the update replaced. */
const WAY_BACK_SOURCE = 'the daemon this update replaced' as const;

/**
 * The bind of the way BACK: the old daemon's own address, whatever the shell or the configuration say now. An update that
 * failed restarts a second time, and by then nothing answers, so the address it had is the one read before the first stop.
 */
export function wayBackBind(incumbent: RecordedBind): RestartBind {
  const bind = decideRestartBind({ shellPort: undefined, homePort: undefined, recorded: incumbent });
  return bind.port === undefined ? bind : { ...bind, port: { ...bind.port, source: WAY_BACK_SOURCE } };
}

/** The one line a restart that moved the port says, once the new daemon really runs there. */
export function movedPortLine(daemon: string, bind: RestartBind): string | undefined {
  if (bind.movesFrom === undefined || bind.port === undefined) return undefined;
  return `${daemon} port ${String(bind.movesFrom)} -> ${String(bind.port.value)} (named by ${bind.port.source})`;
}

/**
 * The refusal when the port a restart moves to cannot be bound: said before anything is stopped. `problem` is the
 * reason in plain words that the bind check gave (`is already in use by another process`, `cannot be used: …`).
 */
export function bindRefusedSentence(daemon: string, bind: RestartBind, problem: string): string {
  const wanted = bind.port;
  return (
    `port ${String(wanted?.value)} (named by ${wanted?.source}) ${problem}, so nothing was changed: ` +
    `${daemon} keeps running on port ${String(bind.movesFrom)}`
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

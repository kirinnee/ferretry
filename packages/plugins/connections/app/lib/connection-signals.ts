/**
 * THE BROWSER SAYING THE NETWORK MAY HAVE CHANGED, AS ONE PORT.
 *
 * Three signals mean "what you knew about your sockets may be stale": the device came back online,
 * the page came back to the foreground (a phone that slept), and the network itself changed
 * (`navigator.connection`, where the browser has it). Each one is the moment to stop waiting out a
 * backoff and to prove the sockets still held are still alive — a phone that wakes holding a socket
 * the far end evicted minutes ago should find out in seconds, not at its next regular ping.
 *
 * A NEW GUESS IS NOT A NEW NETWORK. Chrome fires `navigator.connection`'s "change" also when only its ESTIMATE of the
 * line's speed or delay moved, many times an hour on a line that works. Only another TYPE of network (Wi-Fi to cellular)
 * is a change of network; every other "change" is a `line-estimate`: the held sessions are asked for a sign of life,
 * with the time every ping of theirs has, and nothing is thrown away.
 */

type DaemonId = string;

/** Which signal fired. */
export type ConnectionSignal = 'online' | 'visible' | 'network-change' | 'line-estimate';

/** Where the signals come from, injected so a suite needs no browser. */
export interface ConnectionSignalEnvironment {
  /** Registers `listener` for every signal; returns how to stop. */
  readonly listen: (listener: (signal: ConnectionSignal) => void) => () => void;
}

/** What a signal acts on. The health model and the carrier router, as narrowly as they are used. */
export interface ConnectionSignalTargets {
  /** Every daemon currently reconnecting; a caller with no reconnect loop says so with `() => []`. */
  readonly reconnecting: () => readonly DaemonId[];
  readonly retryNow: (daemonId: DaemonId) => void;
  /** A ping on every held session, with a short deadline. */
  readonly checkLiveness: () => void;
  /** A ping on every held session, with the time every ping of it has. */
  readonly askForLife: () => void;
  /** The page came back to the foreground. */
  readonly shown: () => void;
  /** The device is on a different network than before (back online, or its network type changed). */
  readonly networkChanged: () => void;
}

/** Act on every signal: retry each outage now, and prove each live session is still alive. */
export const watchConnectionSignals = (
  environment: ConnectionSignalEnvironment,
  targets: ConnectionSignalTargets,
): (() => void) =>
  environment.listen(signal => {
    if (signal === 'line-estimate') targets.askForLife();
    else {
      if (signal === 'visible') targets.shown();
      else targets.networkChanged();
      targets.checkLiveness();
    }
    for (const daemonId of targets.reconnecting()) targets.retryNow(daemonId);
  });

/** The slice of a browser this reads. Each part is optional: a browser without one has no such signal. */
export interface ConnectionSignalGlobals {
  readonly window?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  readonly document?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & {
    readonly visibilityState: string;
  };
  readonly navigator?: {
    readonly connection?: {
      /** The kind of network ("wifi", "cellular", "none"); absent on most desktops. */
      readonly type?: string;
      addEventListener(type: 'change', listener: () => void): void;
      removeEventListener(type: 'change', listener: () => void): void;
    };
  };
}

/** The kind of network the browser names, or `undefined` where it names none or there is none at the moment. */
const networkType = (type: string | undefined): string | undefined =>
  type === undefined || type === 'none' || type === 'unknown' ? undefined : type;

/** The page's own signals. `navigator.connection` is feature-detected: Safari and Firefox have none. */
export const browserConnectionSignals = (
  globals: ConnectionSignalGlobals = globalThis as unknown as ConnectionSignalGlobals,
): ConnectionSignalEnvironment => ({
  listen: listener => {
    const online = (): void => listener('online');
    const visibility = (): void => {
      if (globals.document?.visibilityState === 'visible') listener('visible');
    };
    const connection = globals.navigator?.connection;
    let type = networkType(connection?.type);
    const change = (): void => {
      const now = networkType(connection?.type);
      const moved = now !== undefined && type !== undefined && now !== type;
      type = now ?? type;
      listener(moved ? 'network-change' : 'line-estimate');
    };
    globals.window?.addEventListener('online', online);
    globals.document?.addEventListener('visibilitychange', visibility);
    connection?.addEventListener('change', change);
    return () => {
      globals.window?.removeEventListener('online', online);
      globals.document?.removeEventListener('visibilitychange', visibility);
      connection?.removeEventListener('change', change);
    };
  },
});

/**
 * Makes a shell's lock BY ITSELF after an edit (§9.2). The owner's Allow (or an edit that loosens nothing) puts the new file in effect;
 * the lock still says the old content, and a missing one (an add that was held, then allowed) says nothing. This hears the SAME
 * config watch as the lock-keeper, asks the service to bring each shell's lock up to its file, ONE AT A TIME PER SHELL, and tries
 * again after a failure that can heal (10 s, 30 s, 1, 5, 15 minutes, then every 15), and says the closed reason of each failure in the log. It never runs inside a start: a start only READS.
 *
 * Timers live and die with the daemon (`stop`), and nothing is kept on disk: a restart simply looks at every shell again, one
 * after the other, a little after the daemon listens.
 */
import type { Cancel, Clock, ConfigCollectionDef, ConfigPort, Log } from '@ferretry/kernel/contract';
import { type Duration, minutes, seconds } from '@ferretry/std';
import { SHELLS_CONFIG as SHELLS_CONFIG_DEF, type ShellItem } from '../../contract/index.ts';
import type { LagReason } from './lock-lag.ts';
import type { LockRefresh } from './service.ts';

/** The contract widens its defs for the manifest; this reads them back with their shape. */
const SHELLS_CONFIG = SHELLS_CONFIG_DEF as ConfigCollectionDef<ShellItem>;

export interface LockMakerDeps {
  readonly config: Pick<ConfigPort, 'collection' | 'watchState'>;
  readonly clock: Pick<Clock, 'after'>;
  readonly service: { refreshLock(name: string): Promise<LockRefresh>; gaveUp(name: string): void };
  readonly log: Pick<Log, 'warn'>;
}

export interface LockMaker {
  /** Hears every shell file move and starts the boot look. Answers the way to stop everything it started. */
  start(): Cancel;
  /** Looks at every shell once, one after the other. */
  sweep(): Promise<void>;
}

/**
 * After a failure that can heal: 10 s, 30 s, 1, 5, then 15 minutes, and every 15 after that. The first two are quick on purpose: the
 * usual failure is one bad fetch (a busy cache, a dropped connection), and a minute of waiting for the next try cost a whole 4-minute wait
 * in a test its first failure and one slow try.
 */
const RETRY_AFTER: readonly Duration[] = [seconds(10), seconds(30), minutes(1), minutes(5), minutes(15)];
/** How many times a result is thrown away because the file or the lock moved meanwhile, before the look is left to a timer. */
const LOOKS = 3;
/** A little after the daemon listens: the boot look never runs before it. */
const BOOT_DELAY_SECONDS = 15;

export function lockMaker({ config, clock, service, log }: LockMakerDeps): LockMaker {
  const lines = new Map<string, Promise<void>>();
  const timers = new Map<string, Cancel>();
  const tries = new Map<string, number>();
  let stopped = false;

  const later = (name: string, reason?: LagReason): void => {
    const done = tries.get(name) ?? 0;
    // A build that failed costs machine power and a typo never heals: tried at 10 s, 30 s, 1, 5 and 15 minutes, then not until the file
    // changes or the next boot. The service is told, so the page stops saying "being made again" and says what is true.
    if (reason === 'cannot-build' && done >= RETRY_AFTER.length) {
      service.gaveUp(name);
      return;
    }
    tries.set(name, done + 1);
    const wait = RETRY_AFTER[done] ?? minutes(15);
    // The reason is one word of a closed list of ours, never nix's own text (it can hold a path or an address).
    log.warn('a shell lock could not be made yet and is tried again', {
      shell: name,
      reason: reason ?? 'not-made',
      tryAgainInSeconds: Math.round(Number(wait) / 1000),
    });
    timers.set(
      name,
      clock.after(wait, () => void request(name)),
    );
  };

  const look = async (name: string): Promise<void> => {
    for (let attempt = 0; attempt < LOOKS; attempt += 1) {
      let result: LockRefresh;
      try {
        result = await service.refreshLock(name);
      } catch {
        log.warn('a shell lock could not be brought up to its file', { shell: name });
        if (!stopped) later(name, 'failed');
        return;
      }
      if (result.kind === 'changed') continue; // the file or the lock moved while nix ran: look anew
      if (result.kind === 'behind' && result.heals) {
        if (!stopped) later(name, result.reason);
        return;
      }
      tries.delete(name); // made, current, gone, or waiting for a person: nothing is tried by itself until the next change or boot
      return;
    }
    if (!stopped) later(name);
  };

  const request = (name: string): Promise<void> => {
    if (stopped) return Promise.resolve();
    timers.get(name)?.();
    timers.delete(name);
    const turn = (lines.get(name) ?? Promise.resolve()).then(() => look(name));
    lines.set(name, turn);
    return turn;
  };

  const sweep = async (): Promise<void> => {
    for (const name of [...config.collection(SHELLS_CONFIG).keys()]) await request(name);
  };

  return {
    sweep,
    start() {
      const unwatch = config.watchState(SHELLS_CONFIG, change => {
        if (change.name === undefined) return;
        tries.delete(change.name); // a change of the file starts the tries again
        void request(change.name);
      });
      const boot = clock.after(seconds(BOOT_DELAY_SECONDS), () => void sweep());
      return () => {
        stopped = true;
        unwatch();
        boot();
        for (const cancel of timers.values()) cancel();
        timers.clear();
      };
    },
  };
}

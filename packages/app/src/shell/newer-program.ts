/**
 * A NEWER PROGRAM IS READY FOR THIS COMPUTER, and nothing was closed by it: a round that changes no contract leaves every part open, so the line at the
 * top of the pages (`behind-bar.tsx`) never comes, and a page loaded anew would say nothing of it. It is told quietly: a dot at Settings and one line
 * in Settings. No window, no sound, no buzz.
 *
 * The computer's update door is asked ONCE per load and per computer (the runtime is the load), never again by this: a person who presses Update now
 * is followed by the door's own store in Settings › Updates. It counts only when the door says it is behind and no update runs.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { newerProgramReady } from './update-door.ts';
import { useRuntimeVersion, useShell } from './context.tsx';
import type { ShellRuntime } from './runtime.ts';

interface Looks {
  /** The computers whose door was asked in this load (an answer that did not come is asked again when the computer is reached again). */
  readonly asked: Set<string>;
  /** The computers that said a newer program is ready. */
  readonly ready: Set<string>;
  readonly listeners: Set<() => void>;
}

const looks = new WeakMap<ShellRuntime, Looks>();

const looksOf = (runtime: ShellRuntime): Looks => {
  const found = looks.get(runtime);
  if (found !== undefined) return found;
  const made: Looks = { asked: new Set(), ready: new Set(), listeners: new Set() };
  looks.set(runtime, made);
  return made;
};

/** Whether the computer `daemon` said, once in this load, that a newer program is ready for it. Asks only a computer that is reached. */
export function useNewerProgramReady(daemon: string | undefined): boolean {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const state = looksOf(runtime);
  const connection = daemon === undefined ? undefined : runtime.connection(daemon);
  const client = connection?.kind === 'connected' ? connection.client : undefined;
  // Where THIS app is the older side the computer is the newer one: nothing is behind there, and the door is not asked at all.
  const appIsOlder = daemon !== undefined && client !== undefined && runtime.remedy(daemon) === 'reload-app';
  useEffect(() => {
    if (daemon === undefined || client === undefined || appIsOlder || state.asked.has(daemon)) return;
    state.asked.add(daemon);
    client
      .forPackage('updates')
      .call('GET /v1/update-door', { quiet: true })
      .then(
        raw => {
          if (!newerProgramReady(raw)) return;
          state.ready.add(daemon);
          for (const listener of [...state.listeners]) listener();
        },
        // Not answered (an older build has no door, or the line is down): nothing is said, and the next time it is reached it asks again.
        () => void state.asked.delete(daemon),
      );
  }, [client, daemon, state, appIsOlder]);
  const subscribe = (listener: () => void): (() => void) => {
    state.listeners.add(listener);
    return () => void state.listeners.delete(listener);
  };
  const read = (): boolean => daemon !== undefined && state.ready.has(daemon);
  return useSyncExternalStore(subscribe, read, read);
}

import type { Listed, PhoneBackend, Result } from '../../agent/phones/backend.ts';
import type { ScreenRow } from '../../agent/phones/clean.ts';
import type { PhoneKey } from '../../contract/index.ts';
import { png } from './png.ts';

export const PIXEL: Listed = { id: 'emulator-5554', kind: 'android', name: 'Pixel 8', width: 1080, height: 2400 };
export const SECOND: Listed = { id: 'R5CT123ABC', kind: 'android', name: 'Galaxy', width: 1080, height: 2340 };

const good: Result<void> = { ok: true, value: undefined };

/**
 * A backend with a script: what it lists, what each screenshot is, and every call it was asked for (never the PNG bytes). Every call
 * is counted while it runs (`live`), and a call that is HELD (`hold`, or an `openAnswer` that never comes) ends when its signal
 * fires, as a killed child does, unless `ignoreAbort` says the child cannot be killed.
 */
export function fakeBackend(listed: Listed[] = [PIXEL]) {
  const calls: string[] = [];
  const state = {
    listed,
    listAnswer: undefined as Result<readonly Listed[]> | undefined,
    screens: [png(8, 16)] as (Result<Uint8Array> | Uint8Array)[],
    shots: 0,
    openAnswer: good as Result<void> | Promise<Result<void>>,
    tree: { ok: true, value: [] } as Result<readonly ScreenRow[]>,
    act: good as Result<void>,
    /** Held open: a call that resolves only when the test says (or its signal fires). */
    hold: undefined as Promise<void> | undefined,
    /** Held calls that stay running even when their signal fires (a child that will not die). */
    ignoreAbort: false,
    /** Held list calls (a busy adb): end when their signal fires. */
    listHold: undefined as Promise<void> | undefined,
    live: 0,
    maxLive: 0,
    capturing: 0,
    maxCapturing: 0,
    aborted: 0,
  };
  /** One counted call: runs `work` after the hold, and ends early (as a killed child) when the signal fires. */
  const run = async <T>(
    signal: AbortSignal,
    hold: Promise<unknown> | undefined,
    work: () => Promise<T> | T,
    stopped: T,
  ): Promise<T> => {
    state.live += 1;
    state.maxLive = Math.max(state.maxLive, state.live);
    try {
      if (hold !== undefined) {
        const gone = new Promise<'aborted'>(done => {
          if (state.ignoreAbort) return;
          if (signal.aborted) done('aborted');
          signal.addEventListener('abort', () => done('aborted'), { once: true });
        });
        const how = await Promise.race([hold.then(() => 'held' as const), gone]);
        if (how === 'aborted') {
          state.aborted += 1;
          return stopped;
        }
      }
      return await work();
    } finally {
      state.live -= 1;
    }
  };
  const act = (line: string, signal: AbortSignal) =>
    run<Result<void>>(signal, state.hold, () => (calls.push(line), state.act), {
      ok: false,
      sentence: 'That was stopped.',
    });
  const backend: PhoneBackend = {
    list: async signal =>
      await run<Result<readonly Listed[]>>(
        signal,
        state.listHold,
        () => state.listAnswer ?? { ok: true, value: state.listed },
        {
          ok: false,
          sentence: 'stopped',
        },
      ),
    open: async (id, signal) => {
      calls.push(`open ${id}`);
      const answer = state.openAnswer;
      return await run<Result<void>>(signal, answer instanceof Promise ? answer : undefined, () => answer, {
        ok: false,
        sentence: 'That was stopped.',
      });
    },
    resized: async (id, w, h) => void calls.push(`resized ${id} ${String(w)}x${String(h)}`),
    forget: id => void calls.push(`forget ${id}`),
    screenshot: async (id, signal) => {
      calls.push(`screenshot ${id}`);
      return await run<Result<Uint8Array>>(
        signal,
        state.hold,
        () => {
          state.capturing += 1;
          state.maxCapturing = Math.max(state.maxCapturing, state.capturing);
          try {
            const screen = state.screens[Math.min(state.shots, state.screens.length - 1)];
            state.shots += 1;
            if (screen === undefined) return { ok: false as const, sentence: 'no screen' };
            return screen instanceof Uint8Array ? { ok: true as const, value: screen } : screen;
          } finally {
            state.capturing -= 1;
          }
        },
        { ok: false, sentence: 'That was stopped.' },
      );
    },
    tap: (id, x, y, signal) => act(`tap ${id} ${String(x)},${String(y)}`, signal),
    longPress: (id, x, y, ms, signal) => act(`long ${id} ${String(x)},${String(y)} ${String(ms)}`, signal),
    swipe: (id, a, b, ms, signal) => act(`swipe ${id} ${a.join(',')}>${b.join(',')} ${String(ms)}`, signal),
    type: (id, text, signal) => act(`type ${id} ${text}`, signal),
    key: (id, key: PhoneKey, signal) => act(`key ${id} ${key}`, signal),
    tree: async (id, signal) => {
      calls.push(`tree ${id}`);
      return await run<Result<readonly ScreenRow[]>>(signal, state.hold, () => state.tree, {
        ok: false,
        sentence: 'That was stopped.',
      });
    },
  };
  return { backend, calls, state };
}

import type { Listed, PhoneBackend, Result } from '../../agent/phones/backend.ts';
import type { ScreenRow } from '../../agent/phones/clean.ts';
import type { PhoneKey } from '../../contract/index.ts';
import { png } from './png.ts';

export const PIXEL: Listed = { id: 'emulator-5554', kind: 'android', name: 'Pixel 8', width: 1080, height: 2400 };
export const SECOND: Listed = { id: 'R5CT123ABC', kind: 'android', name: 'Galaxy', width: 1080, height: 2340 };

const good: Result<void> = { ok: true, value: undefined };

/** A backend with a script: what it lists, what each screenshot is, and every call it was asked for (never the PNG bytes). */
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
    /** Held open: a call that resolves only when the test says. */
    hold: undefined as Promise<void> | undefined,
    capturing: 0,
    maxCapturing: 0,
  };
  const record = async (line: string): Promise<Result<void>> => {
    calls.push(line);
    if (state.hold !== undefined) await state.hold;
    return state.act;
  };
  const backend: PhoneBackend = {
    list: async () => state.listAnswer ?? { ok: true, value: state.listed },
    open: async id => {
      calls.push(`open ${id}`);
      return await state.openAnswer;
    },
    resized: async (id, w, h) => void calls.push(`resized ${id} ${String(w)}x${String(h)}`),
    forget: id => void calls.push(`forget ${id}`),
    screenshot: async id => {
      calls.push(`screenshot ${id}`);
      state.capturing += 1;
      state.maxCapturing = Math.max(state.maxCapturing, state.capturing);
      try {
        const screen = state.screens[Math.min(state.shots, state.screens.length - 1)];
        state.shots += 1;
        if (screen === undefined) return { ok: false, sentence: 'no screen' };
        return screen instanceof Uint8Array ? { ok: true, value: screen } : screen;
      } finally {
        state.capturing -= 1;
      }
    },
    tap: (id, x, y) => record(`tap ${id} ${String(x)},${String(y)}`),
    longPress: (id, x, y, ms) => record(`long ${id} ${String(x)},${String(y)} ${String(ms)}`),
    swipe: (id, a, b, ms) => record(`swipe ${id} ${a.join(',')}>${b.join(',')} ${String(ms)}`),
    type: (id, text) => record(`type ${id} ${text}`),
    key: (id, key: PhoneKey) => record(`key ${id} ${key}`),
    tree: async id => {
      calls.push(`tree ${id}`);
      return state.tree;
    },
  };
  return { backend, calls, state };
}

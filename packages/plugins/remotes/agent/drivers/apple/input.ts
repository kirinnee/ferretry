/**
 * What may be tapped, swiped, typed and pressed on a simulator, as ARGV WORDS for `idb`. Neither `xcrun` nor `idb` is ever run
 * through a shell, so nothing here is quoted: every word is a checked integer, a checked simulator id, a name from a table, or text
 * that follows a `--` so it can only be data. The Android driver's `Done` / `refuse` / `pointWords` are reused: one shape of answer.
 */
import { done, pointWords, refuse, type Done } from '../android/input.ts';

export { done, pointWords, refuse, type Done };

/** A simulator id is a UUID: it never starts with `-`, so an id cannot become a flag. */
const UDID = /^[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}$/;

export function udidOf(udid: string): Done<string> {
  return UDID.test(udid) ? done(udid) : refuse('That is not a simulator id Xcode could have listed.');
}

const TEXT_MAX = 200;
export const SWIPE_SECONDS = { min: 0.01, max: 5, usual: 0.3 } as const;

/** The hardware buttons `idb ui button` knows, by the names the app uses. A name that is not here is refused. */
export const KEYS = { home: 'HOME', lock: 'LOCK', siri: 'SIRI', side: 'SIDE_BUTTON' } as const;

export function keyWord(name: string): Done<string> {
  const word = Object.entries(KEYS).find(([key]) => key === name)?.[1];
  return word === undefined
    ? refuse(`"${name.slice(0, 24)}" is not a button this driver presses: ${Object.keys(KEYS).join(', ')}.`)
    : done(word);
}

export function swipeWords(
  from: readonly [number, number],
  to: readonly [number, number],
  seconds: number,
): Done<readonly string[]> {
  const a = pointWords(from[0], from[1]);
  if (!a.ok) return a;
  const b = pointWords(to[0], to[1]);
  if (!b.ok) return b;
  if (!Number.isFinite(seconds) || seconds < SWIPE_SECONDS.min || seconds > SWIPE_SECONDS.max) {
    return refuse(`A swipe takes ${String(SWIPE_SECONDS.min)} to ${String(SWIPE_SECONDS.max)} seconds.`);
  }
  return done([...a.value, ...b.value, '--duration', String(seconds)]);
}

/**
 * Text for `idb ui text`: plain keyboard characters only (the simulator's keyboard events cannot type a newline or anything
 * outside printable ASCII). It goes after `--`, so text that looks like a flag (`--udid`) is still just text.
 */
export function textWords(text: string): Done<readonly string[]> {
  if (text === '') return refuse('There is no text to type.');
  if (text.length > TEXT_MAX) return refuse(`Text to type is at most ${String(TEXT_MAX)} characters.`);
  if (!/^[\x20-\x7e]+$/.test(text)) {
    return refuse(
      'Only plain keyboard characters can be typed: for a new line press a button, other characters cannot be typed.',
    );
  }
  return done(['--', text]);
}

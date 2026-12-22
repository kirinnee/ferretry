import type { KeyOf } from '../../../contract/index.ts';

/**
 * What may be typed, tapped and pressed on a phone, as ARGV WORDS. Nothing here builds a shell string for THIS machine (adb is run with
 * an argv array); the one place a shell does read our words is the phone's own `sh`, which `adb shell` hands the joined words to, so
 * the typed text is quoted for that and every number is a checked integer. A word we did not make from a number or a name in a
 * table never reaches adb.
 */

/** One sentence back, or the value. Nothing in the driver throws for a bad request. */
export type Done<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly sentence: string };
export const done = <T>(value: T): Done<T> => ({ ok: true, value });
export const refuse = (sentence: string): Done<never> => ({ ok: false, sentence });

/** `adb -s` takes any USB serial or `host:port`; it never starts with `-`, so a serial cannot become a flag. */
const SERIAL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const EMULATOR_SERIAL = /^emulator-\d{4,5}$/;
const AVD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const isEmulatorSerial = (serial: string): boolean => EMULATOR_SERIAL.test(serial);

export function serialOf(serial: string): Done<string> {
  return SERIAL.test(serial) ? done(serial) : refuse('That is not a phone id adb could have listed.');
}
export function avdNameOf(name: string): Done<string> {
  return AVD_NAME.test(name) ? done(name) : refuse('That is not an emulator name.');
}

const TEXT_MAX = 200;
export const COORDINATE_MAX = 20_000;
export const SWIPE_MS = { min: 10, max: 5_000, usual: 300 } as const;

/** Android key codes by the names the app uses. A key that is not here is refused, so a name is never a number we did not choose. */
export const KEYS = {
  back: 4,
  home: 3,
  recents: 187,
  enter: 66,
  backspace: 67,
  delete: 67,
  tab: 61,
  escape: 111,
  menu: 82,
  power: 26,
  'volume-up': 24,
  'volume-down': 25,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
} as const satisfies { readonly [K in KeyOf<'android'>]: number } & Readonly<Record<string, number>>;

export function keyWord(name: string): Done<string> {
  const code = Object.entries(KEYS).find(([key]) => key === name)?.[1];
  return code === undefined
    ? refuse(`"${name.slice(0, 24)}" is not a key this driver presses: ${Object.keys(KEYS).join(', ')}.`)
    : done(String(code));
}

const integer = (value: number, max: number, what: string): Done<string> =>
  Number.isInteger(value) && value >= 0 && value <= max
    ? done(String(value))
    : refuse(`${what} must be a whole number from 0 to ${String(max)}.`);

export function pointWords(x: number, y: number): Done<readonly string[]> {
  const px = integer(x, COORDINATE_MAX, 'A screen position');
  if (!px.ok) return px;
  const py = integer(y, COORDINATE_MAX, 'A screen position');
  return py.ok ? done([px.value, py.value]) : py;
}

export function swipeWords(
  from: readonly [number, number],
  to: readonly [number, number],
  ms: number,
): Done<readonly string[]> {
  const a = pointWords(from[0], from[1]);
  if (!a.ok) return a;
  const b = pointWords(to[0], to[1]);
  if (!b.ok) return b;
  if (!Number.isInteger(ms) || ms < SWIPE_MS.min || ms > SWIPE_MS.max) {
    return refuse(`A swipe takes ${String(SWIPE_MS.min)} to ${String(SWIPE_MS.max)} milliseconds.`);
  }
  return done([...a.value, ...b.value, String(ms)]);
}

/**
 * Text for `adb shell input text`. That command takes plain keyboard characters only, turns `%s` into a space, and cannot type a
 * newline (that is the Enter key) or a character outside printable ASCII. Each of those is a sentence, never a guess. What is left is
 * wrapped in single quotes for the phone's shell, with each `'` closed, escaped and reopened, so no character of it is ever shell syntax.
 */
export function textWord(text: string): Done<string> {
  if (text === '') return refuse('There is no text to type.');
  if (text.length > TEXT_MAX) return refuse(`Text to type is at most ${String(TEXT_MAX)} characters.`);
  if (!/^[\x20-\x7e]+$/.test(text)) {
    return refuse(
      'Android types plain keyboard characters only: for a new line press the enter key, other characters cannot be typed.',
    );
  }
  if (text.includes('%s')) return refuse('A "%s" cannot be typed this way: Android would turn it into a space.');
  const spaced = text.replaceAll(' ', '%s');
  return done(`'${spaced.replaceAll("'", `'\\''`)}'`);
}

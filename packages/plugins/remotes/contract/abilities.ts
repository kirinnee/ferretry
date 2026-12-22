import { MAX_MESSAGE_BYTES, MAX_PICTURE_BYTES, type PhoneKey, type PhoneKind } from './channel.ts';

/**
 * WHAT EACH KIND OF PHONE CAN DO: named ONCE, here, and read by every half (the drivers, the worker, the daemon's checks and the
 * app's buttons), so a thing cannot be offered on a screen that no driver can do, and a driver cannot quietly lose a thing the
 * screen offers. Three guards hold the halves together:
 *
 *   - a driver's key table is typed `{ [K in KeyOf<kind>]: … }`, so a key named here that a driver cannot press is a TYPE ERROR;
 *   - {@link KEY_REASONS} is typed the same way over the keys a kind CANNOT press, so a key that is neither pressable nor
 *     explained is a type error too, and every greyed button has a sentence a person can read;
 *   - `tests/unit/abilities.test.ts` reads each driver's real table against this one.
 */

export interface Ability {
  /** The hardware or navigation keys a driver presses for this kind (the channel's `key` message). */
  readonly keys: readonly PhoneKey[];
  /** `tap`, `swipe` and the long press of the one finger a driver has (`touch` messages of pointer 0). */
  readonly touch: 'none' | 'tap' | 'tap-swipe';
  /** Typed text (`text` message). */
  readonly text: boolean;
  /** The text tree of the screen (`tree` message). */
  readonly tree: boolean;
}

export const PHONE_ABILITIES = {
  android: { keys: ['back', 'home', 'recents', 'enter', 'backspace'], touch: 'tap-swipe', text: true, tree: true },
  ios: { keys: ['home', 'side', 'enter', 'backspace'], touch: 'tap-swipe', text: true, tree: true },
  ipados: { keys: ['home', 'side', 'enter', 'backspace'], touch: 'tap-swipe', text: true, tree: true },
  watchos: { keys: [], touch: 'tap', text: false, tree: false },
} as const satisfies Record<PhoneKind, Ability>;

/** The keys a driver of this kind presses; a driver's table is typed over exactly these. */
export type KeyOf<K extends PhoneKind> = (typeof PHONE_ABILITIES)[K]['keys'][number];
/** The keys this kind has no driver for. */
export type MissingKey<K extends PhoneKind> = Exclude<PhoneKey, KeyOf<K>>;

const BY_ADB = 'adb has no command for it';
const BY_IDB = 'idb has no command for it';
const WATCH = 'An Apple Watch simulator takes taps and pictures only.';

/**
 * Why a key that a kind cannot press is greyed, in words for a person. Typed over the keys the kind cannot press, so adding a
 * key to `abilities` makes its sentence here a type error until it is removed, and adding a key to the channel makes every kind
 * name it in one list or the other.
 */
export const KEY_REASONS = {
  android: {
    rotate: `Rotate is not offered: ${BY_ADB} that is safe to press, so turn the emulator itself.`,
    shake: 'Android has no shake button.',
    crown: 'Android has no crown.',
    side: 'Android has no side button to press from here: use Home or Recents.',
  },
  ios: {
    back: 'iPhone has no back button: swipe from the left edge of the screen instead.',
    recents: 'iPhone has no recents button: swipe up from the bottom edge and hold.',
    rotate: `Rotate is not offered: ${BY_IDB} that is checked, so turn the simulator itself.`,
    shake: `Shake is not offered: ${BY_IDB} that is checked, so use Device › Shake in the Simulator.`,
    crown: 'An iPhone has no crown.',
  },
  ipados: {
    back: 'iPad has no back button: swipe from the left edge of the screen instead.',
    recents: 'iPad has no recents button: swipe up from the bottom edge and hold.',
    rotate: `Rotate is not offered: ${BY_IDB} that is checked, so turn the simulator itself.`,
    shake: `Shake is not offered: ${BY_IDB} that is checked, so use Device › Shake in the Simulator.`,
    crown: 'An iPad has no crown.',
  },
  watchos: {
    back: WATCH,
    home: WATCH,
    recents: WATCH,
    rotate: WATCH,
    shake: WATCH,
    crown: `Crown is not offered: ${BY_IDB} that is checked. ${WATCH}`,
    side: WATCH,
    enter: WATCH,
    backspace: WATCH,
  },
} as const satisfies { readonly [K in PhoneKind]: { readonly [M in MissingKey<K>]: string } };

/** What a kind can press, or the sentence that says why it cannot. */
export function keyAbility(
  kind: PhoneKind,
  key: PhoneKey,
): { readonly can: true } | { readonly can: false; readonly reason: string } {
  if ((PHONE_ABILITIES[kind].keys as readonly PhoneKey[]).includes(key)) return { can: true };
  const reasons: Readonly<Partial<Record<PhoneKey, string>>> = KEY_REASONS[kind];
  return { can: false, reason: reasons[key] ?? 'This phone cannot press that.' };
}

/** The same for the other things a person does to a phone. */
export const touchAbility = (kind: PhoneKind): Ability['touch'] => PHONE_ABILITIES[kind].touch;
export const canType = (kind: PhoneKind): boolean => PHONE_ABILITIES[kind].text;
export const canReadTree = (kind: PhoneKind): boolean => PHONE_ABILITIES[kind].tree;

/**
 * THE PICTURE A DRIVER HANDS THE WORKER, and what the worker may send on. A driver returns a PNG (what `screencap -p` and
 * `simctl io … screenshot` write) of at most `DRIVER_PICTURE_MAX_BYTES` and `DRIVER_PICTURE_MAX_PIXELS`; the worker re-encodes it
 * as the JPEG the channel carries, of at most {@link MAX_PICTURE_BYTES}. Both numbers are checked BEFORE a decoder sees a byte
 * (the PNG's own header names its size), because the bytes come from whatever is on a phone.
 */
export const DRIVER_PICTURE_FORMAT = 'png';
export const DRIVER_PICTURE_MAX_BYTES = 16 * 1_048_576;
/** 8 megapixels: a 1440 x 3120 phone is 4.5, a 13-inch iPad 5.7; a decode may take up to 20 bytes a pixel, so this bounds it to 160 MB. */
export const DRIVER_PICTURE_MAX_PIXELS = 8 * 1_048_576;
export const CHANNEL_PICTURE_FORMAT = 'jpeg';
export { MAX_MESSAGE_BYTES, MAX_PICTURE_BYTES };

/**
 * A row of the text tree: `bounds` is `[x, y, width, height]` in the phone's own screen pixels (the picture's own pixels): a
 * corner and a size, never two corners. A driver whose tool says points or two corners converts before it hands rows over.
 */
export const TREE_BOUNDS_MEANING = 'x, y, width, height' as const;

/** The most a person's finger may rest and still be one tap, in screen pixels; and how long a press must last to be a long one. */
export const TAP_SLOP_PIXELS = 24;
export const LONG_PRESS_MS = 500;
/** What a swipe or a long press may last, held to what the drivers' tools accept. */
export const GESTURE_MS = { min: 10, max: 5_000 } as const;

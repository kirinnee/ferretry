/**
 * THE LANGUAGE OF A FACE: every word a face's code may call, and nothing else. This file is the promise between the guide
 * and the helper that implements it (`app/scripts/face-shell/`): the helper must satisfy it, the guide teaches from it
 * (`fy render guide face-types`). A new word needs the helper's owner to agree FIRST: the helper has to fit in about 4 KB.
 *
 * Written as a module so it never leaks globals into the packages that compile this folder; in a face these are plain words
 * (no `import`, no `window`, no `document`: there are none).
 */
import type { FaceKey, FacePlace, FaceWorld } from './types.ts';

/** Say how the face looks. Called again whenever the world changes or a `state` is set; return the HTML as text. */
export declare function face(draw: (world: FaceWorld) => string): void;

/**
 * A value the face remembers: `const [score, setScore] = state('score', 0)`. Setting it draws again. The name is the
 * value's own and the same name is the same value wherever it is called, in or out of `face(...)`; the start is used the first time. Plain data only (numbers, words, true/false, lists, objects of those).
 */
export declare function state<T>(name: string, start: T): readonly [T, (next: T | ((current: T) => T)) => void];

/**
 * What to do when a `data-tap` is pressed. `data-tap="pick:3"` calls `tap('pick', fn)` with `value` "3" (what follows the first
 * colon; empty when there is none); `x`, `y` are where in the face, in pixels. Call it once, outside `face(...)`: a name has
 * one handler, a second call replaces it.
 */
export declare function tap(
  name: string,
  fn: (at: { readonly x: number; readonly y: number; readonly value: string }) => void,
): void;

/** What to do when an arrow key, Space or Enter is pressed while the face has the focus. Never a letter or a number. */
export declare function key(fn: (key: FaceKey) => void): void;

/** Run `fn` every `seconds` (0.1 or more). Stops with the face. Call it once, outside `face(...)`. */
export declare function every(seconds: number, fn: () => void): void;

/**
 * A number that moves softly to `target` over `seconds`; ask again each draw. Jumps at once when `world.still` ("reduce
 * motion"). `name` keeps one glide apart from another.
 */
export declare function glide(name: string, target: number, seconds: number): number;

/** A number from 0 up to (not including) 1, always the same for the same text. Makes a ferret's spot or colour stay put. */
export declare function steady(text: string): number;

/** Open our real chat of ferret `id` (a number of `world.ferrets`). */
export declare function open(id: number): void;
/** Close it. */
export declare function close(): void;
/** Go to one of our own pages; the corner button then says how to come back. */
export declare function go(place: FacePlace): void;

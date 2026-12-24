import { FACE_KEYS, FACE_LIMITS, FACE_PART_NAMES, FACE_PLACES } from '../../fy-render/bounds.ts';
import type { FaceEnd, FaceKey, FacePart, FacePlace, FaceProblem, FaceWorld } from '../../fy-render/bounds.ts';

/**
 * WHAT THE SIDES OF A FACE SAY TO EACH OTHER: the app and the visible frame over a private port, the frame and the Worker the
 * ferret's code runs in. Everything that comes from the Worker is read by {@link readFromFace}, everything that comes from the frame
 * by {@link readFromFrame}: exact kinds, bounded values, and nothing in either direction can carry a word for a ferret.
 */

/** The app's colours: what `var(--fg)` means in a face. The frame admits each by the rule of `html-kit.ts`. */
export interface FacePaint {
  readonly scheme: 'dark' | 'light';
  readonly tokens: Readonly<Record<string, string>>;
}

export type AppToFrame =
  | {
      readonly kind: 'start';
      readonly code: string;
      /** Where in the file the code starts, so a sentence can name the line. */
      readonly codeLine: number;
      readonly css: string;
      readonly paint: FacePaint;
      readonly world: FaceWorld;
    }
  | { readonly kind: 'world'; readonly world: FaceWorld }
  | { readonly kind: 'paint'; readonly paint: FacePaint }
  /** Is the frame on the screen? Off it, the code stands still. */
  | { readonly kind: 'shown'; readonly shown: boolean };

export type FrameToApp =
  /** Every second. The app ends a frame that stops saying it: a Worker without end can take the frame's process along. */
  | { readonly kind: 'beat' }
  | { readonly kind: 'drawn' }
  | { readonly kind: 'parts'; readonly parts: readonly FacePart[] }
  | { readonly kind: 'open'; readonly id: number }
  | { readonly kind: 'close' }
  | { readonly kind: 'go'; readonly place: FacePlace }
  | { readonly kind: 'escape' }
  | ({ readonly kind: 'problem' } & FaceProblem)
  | { readonly kind: 'ended'; readonly why: FaceEnd; readonly problem?: FaceProblem };

/** Frame to Worker. */
export type ToFace =
  | { readonly kind: 'world'; readonly world: FaceWorld }
  | { readonly kind: 'ping' }
  /** The last drawing was dealt with: the next one may come. */
  | { readonly kind: 'next' }
  | { readonly kind: 'shown'; readonly shown: boolean }
  | { readonly kind: 'tap'; readonly name: string; readonly value: string; readonly x: number; readonly y: number }
  | { readonly kind: 'key'; readonly key: FaceKey };

/** Worker to frame. The code of a face can say these by itself, without our helper. */
export type FromFace =
  | { readonly kind: 'draw'; readonly html: string }
  | { readonly kind: 'pong' }
  | { readonly kind: 'open'; readonly id: number }
  | { readonly kind: 'close' }
  | { readonly kind: 'go'; readonly place: FacePlace }
  | ({ readonly kind: 'failed' } & FaceProblem);

export const FACE_WIRE = {
  pingMs: 1_000,
  /** Messages of one face in one second: its drawings and room for the rest. Over it the face is ended. */
  messagesPerSecond: 240,
  /** After a heavy drawing a face rests three times as long as it took, at most this long. */
  longestRestMs: 2_000,
  /** The code of a face may open, close or go somewhere this often. A person's press is not counted. */
  actEveryMs: 250,
  problemWords: 300,
} as const;

const keyNames: Readonly<Record<string, FaceKey>> = {
  ' ': 'space',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  Enter: 'enter',
};
/** The only keys a face ever hears, and only while it has the focus. */
export const faceKeyOf = (key: string): FaceKey | undefined =>
  Object.hasOwn(keyNames, key) && FACE_KEYS.includes(keyNames[key] as FaceKey) ? keyNames[key] : undefined;

const isId = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0;
const isPlace = (value: unknown): value is FacePlace => (FACE_PLACES as readonly unknown[]).includes(value);

/** Words of a face, to show: one line, without control characters, bounded. */
export const problemOf = (words: unknown, line?: unknown): FaceProblem => ({
  // Cut first: cleaning a hundred million letters takes a second.
  words: (typeof words === 'string' ? words : 'something went wrong')
    .slice(0, 4 * FACE_WIRE.problemWords)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is taken out
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .slice(0, FACE_WIRE.problemWords),
  ...(isId(line) ? { line } : {}),
});

const record = (data: unknown): Record<string, unknown> | null =>
  typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null;

export const readFromFace = (data: unknown): FromFace | null => {
  const { kind, html, id, place, words, line } = record(data) ?? {};
  if (kind === 'pong' || kind === 'close') return { kind };
  if (kind === 'draw' && typeof html === 'string') return { html, kind };
  if (kind === 'open' && isId(id)) return { id, kind };
  if (kind === 'go' && isPlace(place)) return { kind, place };
  if (kind === 'failed') return { kind, ...problemOf(words, line) };
  return null;
};

const ENDS: readonly unknown[] = ['failed', 'silent', 'flood', 'slow', 'left', 'closed'] satisfies FaceEnd[];

const readPart = (data: unknown): FacePart | null => {
  const { name, ferret, x, y, w, h } = record(data) ?? {};
  if (!(FACE_PART_NAMES as readonly unknown[]).includes(name) || !isId(ferret)) return null;
  const numbers = [x, y, w, h];
  if (!numbers.every(value => typeof value === 'number' && Math.abs(value) < 100_000)) return null;
  const [left, top, wide, high] = numbers as [number, number, number, number];
  return { ferret, h: Math.max(0, high), name: name as FacePart['name'], w: Math.max(0, wide), x: left, y: top };
};

export const readFromFrame = (data: unknown): FrameToApp | null => {
  const { kind, id, place, words, line, why, problem, parts } = record(data) ?? {};
  if (kind === 'beat' || kind === 'drawn' || kind === 'close' || kind === 'escape') return { kind };
  if (kind === 'open' && isId(id)) return { id, kind };
  if (kind === 'go' && isPlace(place)) return { kind, place };
  if (kind === 'problem') return { kind, ...problemOf(words, line) };
  if (kind === 'ended' && ENDS.includes(why)) {
    const said = record(problem);
    return { kind, why: why as FaceEnd, ...(said === null ? {} : { problem: problemOf(said.words, said.line) }) };
  }
  if (kind === 'parts' && Array.isArray(parts))
    return {
      kind,
      parts: parts.slice(0, FACE_LIMITS.parts).flatMap(part => {
        const read = readPart(part);
        return read === null ? [] : [read];
      }),
    };
  return null;
};

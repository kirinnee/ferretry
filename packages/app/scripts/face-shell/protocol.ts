/** What the four sides of a face say to each other, and the limits they share. */

export const FACE_LIMITS = {
  /** Letters of HTML and CSS in one drawing. */
  drawing: 262_144,
  elements: 5_000,
  depth: 100,
  /**
   * Milliseconds a drawing may hold Safari on a Mac, as `weight.ts` counts them. A phone is taken to be four times slower: A GUESS, until
   * a real iPhone was tried.
   */
  weight: 250,
  longestRestMs: 2_000,
  /** Elements times steps of animation that are looked at to weigh a drawing. */
  readings: 20_000,
  animations: 300,
  /** Pixels of all built-in pictures together. */
  pixels: 8_000_000,
  tracks: 200,
  gridsInGrids: 5,
  flexInFlex: 20,
  rulesInRules: 3,
  /** Rules times elements. */
  questions: 1_000_000,
  /** Characters that rules, not the HTML, may put into the drawing. */
  words: 1_000_000,
  /** A face that has not answered for this long is ended. */
  silenceMs: 5_000,
  pingMs: 1_000,
  /** Messages of one face in one second: 60 drawings and room for the rest. Over it the face is ended. */
  messagesPerSecond: 240,
} as const;

/** The only keys a face ever hears, and only while it has the focus. */
export const FACE_KEYS: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  ' ',
  'Enter',
]);

/** Face to drawer. It is hostile until read: every field is checked by the reader. */
export type FromFace =
  | { readonly kind: 'draw'; readonly html: string; readonly css: string }
  | { readonly kind: 'pong' }
  | { readonly kind: 'open'; readonly ferret: number }
  | { readonly kind: 'go'; readonly place: string };

/** Drawer to face. */
export type ToFace =
  | { readonly kind: 'facts'; readonly facts: unknown }
  | { readonly kind: 'ping' }
  | { readonly kind: 'tap'; readonly name: string }
  | { readonly kind: 'key'; readonly key: string };

export type FaceEnd = 'silent' | 'flood' | 'start';

/** Drawer to app, over the port of the handshake. */
export type ToApp =
  /** Every second. The app ends a frame that stops saying it: a Worker without end can take the frame's process along. */
  | { readonly kind: 'beat' }
  | { readonly kind: 'drawn' }
  | { readonly kind: 'refused'; readonly why: string }
  | { readonly kind: 'error'; readonly why: string }
  | { readonly kind: 'ended'; readonly why: FaceEnd }
  | { readonly kind: 'open'; readonly ferret: number }
  | { readonly kind: 'go'; readonly place: string }
  | { readonly kind: 'escape' };

export const readFromFace = (data: unknown): FromFace | null => {
  if (typeof data !== 'object' || data === null) return null;
  const { kind, html, css, ferret, place } = data as Record<string, unknown>;
  if (kind === 'pong') return { kind };
  if (kind === 'draw' && typeof html === 'string' && typeof css === 'string') return { css, html, kind };
  if (kind === 'open' && typeof ferret === 'number' && Number.isInteger(ferret) && ferret >= 0) return { ferret, kind };
  if (kind === 'go' && typeof place === 'string' && /^[a-z]{1,20}$/u.test(place)) return { kind, place };
  return null;
};

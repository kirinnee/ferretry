import { FY_RENDER_LIMITS } from '../fy-render-caps.ts';

/**
 * THE NUMBERS OF A FACE, in one place, so the frame, the app, `fy render check` and the guide quote the same ones
 * (docs/standards/fact-ownership). Plain numbers, no schema. A face past a cap is slowed, then ended with a sentence.
 */
export const FACE_LIMITS = {
  /** The file: the same cap as any `html` block, never written twice. */
  fileBytes: FY_RENDER_LIMITS.htmlBytes,
  /** One drawing the face hands the drawer: bytes of HTML, and elements in it. */
  drawingBytes: 256 * 1024,
  drawingElements: 5_000,
  /** At most this many drawings a second reach the screen; the rest are dropped. */
  drawingsPerSecond: 60,
  /** At most this many `world` messages a second go to the face. */
  worldsPerSecond: 4,
  /** Ferrets in a world; a person with more sees the first this many. */
  ferrets: 200,
  /** Holes (`fy-part`) in one drawing that the app lays a real part over. */
  parts: 8,
  /** The smallest a real chat may be drawn; smaller opens over the whole face, with Back. */
  chatWidth: 320,
  chatHeight: 360,
  /** A face that says nothing for this long is ended, with one line saying why. */
  silentMs: 5_000,
  /** A name in a world, in characters: longer is cut by the app before it gets here, so longer is refused. */
  nameCharacters: 80,
  /** A face's title in its file. */
  titleCharacters: 80,
} as const;

/**
 * WHERE OUR REAL CHAT IS DRAWN OVER THE FACE (piece 7, 1b, items 4 to 7). The face leaves a hole; the app lays its own part there,
 * outside the frame. These are the rules, as plain functions, so each one has a test:
 *
 *  - ONE chat at a time: the first `chat` hole whose face number is a ferret we gave out.
 *  - A hole under 320 x 360 (`FACE_LIMITS`), or an open ferret with no hole at all (a game: "tap a ferret"), is drawn over the
 *    WHOLE face, with Back.
 *  - WHILE HE TYPES NOTHING MOVES: place and ferret stay until the box is left or its words are sent.
 *  - After the chat appears, moves or changes ferret, every yes in it is dead for 750 ms ({@link ARM_MS}).
 */
import { FACE_LIMITS, type FacePart } from '../../fy-render/bounds.ts';

/** How long a chat that just appeared or moved takes no press (the MCP App sheet's rule: `CONSENT_ARM_MS`). */
export const ARM_MS = 750;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Where the chat is: a rectangle of the window, or the whole of it with a Back button. */
type ChatPlace =
  | { readonly kind: 'hole'; readonly key: string; readonly rect: Rect }
  | { readonly kind: 'whole'; readonly key: string };

/** What a chat shows: one ferret, or none. */
export type ChatShown = ChatPlace | undefined;

const finite = (value: number): boolean => Number.isFinite(value);

/** A hole as whole pixels, or `undefined` when it is not a usable box (NaN, negative size). */
export function roundedRect(part: Pick<FacePart, 'x' | 'y' | 'w' | 'h'>): Rect | undefined {
  if (![part.x, part.y, part.w, part.h].every(finite) || part.w <= 0 || part.h <= 0) return undefined;
  return { x: Math.round(part.x), y: Math.round(part.y), w: Math.round(part.w), h: Math.round(part.h) };
}

/** The room kept free at the top of the window for our corner button (44 px + 8 + 8): no chat starts under it. */
export const CORNER_ROOM_PX = 60;

/** A hole kept wholly inside the window (left, top, width and height clamped): a hole at y = -200 would cut the ferret's name off the real chat. */
export function clampRect(rect: Rect, width: number, height: number, minTop = 0): Rect | undefined {
  if (!finite(width) || !finite(height) || width <= 0 || height <= 0) return rect;
  const x = Math.min(Math.max(rect.x, 0), Math.max(width - 1, 0));
  const y = Math.min(Math.max(rect.y, minTop), Math.max(height - 1, 0));
  const w = Math.min(rect.w - (x - rect.x), width - x);
  const h = Math.min(rect.h - (y - rect.y), height - y);
  return w <= 0 || h <= 0 ? undefined : { x, y, w, h };
}

export const tooSmall = (rect: Rect): boolean => rect.w < FACE_LIMITS.chatWidth || rect.h < FACE_LIMITS.chatHeight;

/**
 * Where the chat should be, from what the frame reported and what the face has open.
 * `keyOf` answers the real ferret behind a face number (only numbers we gave out have one).
 */
export function chooseChat(
  parts: readonly FacePart[],
  open: string | undefined,
  keyOf: (id: number) => string | undefined,
  bounds?: { readonly width: number; readonly height: number; readonly minTop?: number },
): ChatShown {
  for (const part of parts) {
    if (part.name !== 'chat') continue;
    const key = keyOf(part.ferret);
    const whole = roundedRect(part);
    const rect =
      whole === undefined || bounds === undefined
        ? whole
        : clampRect(whole, bounds.width, bounds.height, bounds.minTop);
    if (key === undefined || whole === undefined) continue;
    if (rect === undefined) return { kind: 'whole', key };
    return tooSmall(rect) ? { kind: 'whole', key } : { kind: 'hole', key, rect };
  }
  return open === undefined ? undefined : { kind: 'whole', key: open };
}

/** A hole that moves by no more than this many pixels has not moved (a garden that breathes). */
export const SWAY_PX = 2;

export const samePlace = (left: ChatShown, right: ChatShown): boolean => {
  if (left === undefined || right === undefined) return left === right;
  if (left.kind !== right.kind || left.key !== right.key) return false;
  if (left.kind === 'whole' || right.kind === 'whole') return true;
  const near = (one: number, other: number): boolean => Math.abs(one - other) <= SWAY_PX;
  return (
    near(left.rect.x, right.rect.x) &&
    near(left.rect.y, right.rect.y) &&
    near(left.rect.w, right.rect.w) &&
    near(left.rect.h, right.rect.h)
  );
};

/**
 * What the chat does with a new answer of {@link chooseChat}. While `typing`, the place and the ferret stay as they were:
 * a hole that moved, grew, left or changed ferret changes nothing on screen. Returns the place to draw.
 */
export function settle(current: ChatShown, wanted: ChatShown, typing: boolean): ChatShown {
  if (typing && current !== undefined) return current;
  // What counts as not moved does not move: a drift of 2 px at a time adds up against the place on the screen, and the third pixel is a move.
  return samePlace(current, wanted) ? current : wanted;
}

/**
 * Whether a change of place must disarm the yes-buttons: the chat appeared, went to another ferret, or moved or resized by a
 * pixel. (A change from a hole to the whole window moves it too.)
 */
export function movesChat(before: ChatShown, after: ChatShown): boolean {
  if (after === undefined) return false;
  return !samePlace(before, after);
}

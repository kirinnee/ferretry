/**
 * HOW OFTEN ONE VIEWER IS SENT A PICTURE. The person's choice for THIS device ("Picture in Browser": Automatic, Sharp, Smooth, Save data) is decided
 * by the APP, which knows the live way (direct, WebRTC, tunnel, relay): it sends the outcome as one small message on the viewer's own stream,
 * `{"picture":"smooth","fps":30}`, again whenever the choice or the way changes. The daemon only BOUNDS the number (5 to 30) and keeps
 * its own measure of the way: a transport that drops a picture, or still holds bytes, slows THIS viewer to 5 a second for a while
 * (never in Save data, which is already there, and never another viewer: frames are replaced, not queued).
 *
 * A viewer that never sent the message is held to the ordinary 15 a second, as before: the page's own cast may go faster for another viewer.
 */
import {
  isPictureMode,
  MAX_PICTURES_A_SECOND,
  MIN_PICTURES_A_SECOND,
  ORDINARY_PICTURES_A_SECOND,
  type PictureMode,
} from '../../contract/wire/picture-wish.ts';

/** The page's own cast when nobody asks for more: 15 a second. */
export const ORDINARY_PICTURE_MS = 66;
/** Milliseconds between two pictures of a viewer that fell behind: 5 a second. */
export const SLOW_PICTURE_MS = 200;
/** A picture that has waited this long for the way (bytes still held) puts its viewer behind. A shorter wait is the ordinary way and costs nothing. */
export const HELD_BEHIND_MS = 200;
/** How long the way must have been quiet before a viewer that fell behind goes back to its pace. */
export const BEHIND_HOLD_MS = 2_000;
/** How long it must have been quiet before crisp pictures in motion are asked for again: longer, so a way that is just too narrow does not flicker between the two. */
export const CRISP_HOLD_MS = 10_000;

/** What the client message asks for, bounded: the mode and the pictures a second (a missing or odd number is 15). */
export interface PictureWish {
  readonly mode: PictureMode;
  readonly fps: number;
  /** Every picture at the full pixels of the screen, also while the page moves. */
  readonly crisp?: true;
}

/**
 * The words of a client message that sets the wish, e.g. `{"picture":"smooth","fps":30}`; anything else is not one. A short message that
 * HAS a `picture` key but no known wish (a mode of a newer app) is `'dropped'`: it is not input, and it does not end the stream.
 */
export const pictureWishOfMessage = (bytes: Uint8Array): PictureWish | 'dropped' | undefined => {
  // Pointer and key messages are longer than this and are never parsed twice.
  if (bytes.byteLength > 64) return undefined;
  let value: { readonly picture?: unknown; readonly fps?: unknown; readonly crisp?: unknown } | null;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes)) as typeof value;
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== 'object' || !('picture' in value)) return undefined;
  if (!isPictureMode(value.picture)) return 'dropped';
  const asked =
    typeof value.fps === 'number' && Number.isFinite(value.fps) ? Math.round(value.fps) : ORDINARY_PICTURES_A_SECOND;
  return {
    mode: value.picture,
    fps: Math.min(MAX_PICTURES_A_SECOND, Math.max(MIN_PICTURES_A_SECOND, asked)),
    ...(value.crisp === true ? { crisp: true } : {}),
  };
};

export class PicturePace {
  private wish: PictureWish | undefined;
  private behindAt: number | undefined;

  set(wish: PictureWish): void {
    this.wish = wish;
  }

  /** The way did not take a picture (dropped, or bytes still held): this viewer goes slow for a while. */
  behind(now: number): void {
    this.behindAt = now;
  }

  private isBehind(now: number): boolean {
    return this.behindAt !== undefined && now - this.behindAt < BEHIND_HOLD_MS;
  }

  /** The least time between two pictures sent to this viewer: its own, and the ordinary one when it asked for none (the page's cast may go faster for another viewer). */
  intervalMs(now: number): number {
    if (this.wish === undefined) return ORDINARY_PICTURE_MS;
    const own = Math.ceil(1000 / this.wish.fps);
    return this.wish.mode !== 'save' && this.isBehind(now) ? Math.max(own, SLOW_PICTURE_MS) : own;
  }

  /** Whether this viewer wishes crisp pictures in motion: it asked, and its way has taken every picture for a while. */
  crisp(now: number): boolean {
    return this.wish?.crisp === true && (this.behindAt === undefined || now - this.behindAt >= CRISP_HOLD_MS);
  }

  /** The time between pictures this viewer wishes the page's own cast to keep: its own interval, or the ordinary one when it never asked. */
  castMs(now: number): number {
    return this.wish === undefined ? ORDINARY_PICTURE_MS : this.intervalMs(now);
  }
}

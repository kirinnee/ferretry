/**
 * THE PICTURE A DEVICE ASKS FOR ("Picture in Browser"), as the one small message the viewer sends on its own stream and the one frame
 * with which the daemon says it understands it.
 *
 * The APP decides, because it knows the live way (direct, WebRTC, tunnel, relay) and the person's choice; the daemon only bounds the number.
 * `{"picture":"automatic","fps":15}`: a mode and the pictures a second wanted (5 to 30). A daemon that does not know the message ends the stream
 * on it (a key it does not know is ignored), so the app sends it only after the daemon has said `{"pictureWish":1}` right behind its hello; an older app ignores that frame.
 */
import { z } from 'zod';

const PICTURE_MODES = ['automatic', 'sharp', 'smooth', 'save'] as const;
export type PictureMode = (typeof PICTURE_MODES)[number];

export const isPictureMode = (value: unknown): value is PictureMode =>
  typeof value === 'string' && (PICTURE_MODES as readonly string[]).includes(value);

export const MIN_PICTURES_A_SECOND = 5;
export const MAX_PICTURES_A_SECOND = 30;
/** What a wish with no number, or an odd one, asks for: the page's own cast. */
export const ORDINARY_PICTURES_A_SECOND = 15;

/** The frame (text) the daemon sends once, right behind its hello, to say the viewer message below is understood. */
export const PICTURE_WISH_KNOWN_FRAME = '{"pictureWish":1}';
export const BrowserStreamPictureWishKnownSchema = z.object({ pictureWish: z.literal(1) }).strict();

/** How fast a way is: `fast` carries 30 a second (direct, WebRTC); everything else, and a way not known yet, is `slow` (15 at most). */
export type PictureWay = 'fast' | 'slow';
export const pictureWayOf = (carrier: 'direct' | 'webrtc' | 'tunnel' | 'relay' | undefined): PictureWay =>
  carrier === 'direct' || carrier === 'webrtc' ? 'fast' : 'slow';

/** The pictures a second the choice comes to on this way. */
export const picturesAtSecond = (mode: PictureMode, way: PictureWay): number => {
  if (mode === 'save') return MIN_PICTURES_A_SECOND;
  // Only Smooth asks for more than the ordinary 15 (and only on a fast way): the cost of 30 a second is not measured for Automatic.
  if (mode === 'smooth' && way === 'fast') return MAX_PICTURES_A_SECOND;
  return ORDINARY_PICTURES_A_SECOND;
};

/** Whether the choice asks for every picture at the full pixels of the screen, also while the page moves: up to five times the data, so only on a fast way. */
export const crispInMotion = (mode: PictureMode, way: PictureWay): boolean => mode === 'sharp' && way === 'fast';

/** The message the viewer sends for a choice on a way. */
export const pictureWishMessage = (mode: PictureMode, way: PictureWay): string =>
  JSON.stringify({
    picture: mode,
    fps: picturesAtSecond(mode, way),
    ...(crispInMotion(mode, way) ? { crisp: true } : {}),
  });

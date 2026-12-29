/**
 * DURIAN'S ROOM MEASUREMENT, WHICH NO MESSAGE NEEDS (`ui/frame-box.ts`, new in 0.12.0).
 *
 * Durian looks, one frame after a document appears, for a bordered box around it, and writes the room inside that box on the document's
 * root as custom properties. Our own box round a message has a border on a wide screen, so EVERY message counted as framed: the write came
 * after the message had been styled, and the browser styled the whole of it a second time. Scrolling up through a chat of 20,000 rows at
 * 1280 px spent 3.3 s in long tasks with it and 0.5 s without it.
 *
 * Nothing drawn here reads the result: the edge-to-edge part is the animation, which is held as code, and a wide table stays in the
 * message's column (`--dh-table-max` in `dh-theme.css`). So no message is framed, and there is nothing to measure or to write.
 */

/** The space Durian keeps between a grown part and the frame's border. */
export const FRAME_INSET = 4;

/** No box bounds a part: nothing here grows past its column. */
export const roomOf = (): { readonly left: number; readonly right: number; readonly framed: false } => ({
  left: 0,
  right: 0,
  framed: false,
});

/** A measuring job that reads nothing and writes nothing. */
export const docRoomJob = (): (() => undefined) => () => undefined;

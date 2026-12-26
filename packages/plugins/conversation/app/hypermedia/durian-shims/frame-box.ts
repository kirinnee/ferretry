/**
 * DURIAN'S ROOM MEASUREMENT, WHICH NO MESSAGE NEEDS (`ui/frame-box.ts`, new in 0.12.0).
 *
 * Durian looks, one frame after a document appears, for a bordered box around it, and writes the room inside that box on the document's
 * root as custom properties. That write comes after the document has been styled, so a framed message is styled a second time. In a chat a
 * message can stand in a bordered box (a bubble, a card), and rows come and go all the time.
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

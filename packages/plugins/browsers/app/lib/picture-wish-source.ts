/**
 * WHAT THIS DEVICE TELLS THE DAEMON ABOUT ITS PICTURE, and when it says it again: the choice of "Picture in Browser" on the live way,
 * as the one message of `contract/wire/picture-wish.ts`. The message changes when the person changes the choice and when the way
 * changes (the way is looked at every few seconds; it has no event of its own).
 */
import { type PictureMode, pictureWayOf, pictureWishMessage } from '../../contract/wire/picture-wish.ts';

/** How often the live way is looked at while a display is open. */
export const WAY_LOOK_MS = 3_000;

export type Carrier = 'direct' | 'webrtc' | 'tunnel' | 'relay';

export interface PictureWishSource {
  /** The message to send now. */
  message(): string;
  /** Calls `listener` whenever the message is another one; the returned function stops it. */
  subscribe(listener: () => void): () => void;
}

export interface PictureWishDeps {
  readonly choice: () => PictureMode;
  readonly onChoice: (listener: () => void) => () => void;
  readonly carrier: () => Carrier | undefined;
  /** Calls `work` every `milliseconds` until the returned function is called. */
  readonly every: (work: () => void, milliseconds: number) => () => void;
}

export const pictureWishSource = (deps: PictureWishDeps): PictureWishSource => {
  const message = (): string => pictureWishMessage(deps.choice(), pictureWayOf(deps.carrier()));
  return {
    message,
    subscribe: listener => {
      let last = message();
      const check = (): void => {
        const now = message();
        if (now === last) return;
        last = now;
        listener();
      };
      const stopChoice = deps.onChoice(check);
      const stopLooking = deps.every(check, WAY_LOOK_MS);
      return () => {
        stopChoice();
        stopLooking();
      };
    },
  };
};

/** The picture wish of THIS device, built from the real things: the stored choice, and the live way Connections names. */
import { linkModePort } from '@ferretry/plugin-connections/contract';
import { pictureChoice } from './picture-choice.ts';
import { type PictureWishSource, pictureWishSource } from './picture-wish-source.ts';

let source: PictureWishSource | undefined;

export const defaultPictureWishSource = (): PictureWishSource => {
  source ??= pictureWishSource({
    choice: pictureChoice.read,
    onChoice: pictureChoice.subscribe,
    carrier: () => linkModePort().carrierKind?.(),
    every: (work, milliseconds) => {
      const timer = setInterval(work, milliseconds);
      return () => clearInterval(timer);
    },
  });
  return source;
};

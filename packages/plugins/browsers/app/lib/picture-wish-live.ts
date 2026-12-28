/** The picture wish of THIS device for one machine, built from the real things: the stored choice, and the live way Connections names for that machine. */
import { linkModePort } from '@ferretry/plugin-connections/contract';
import { pictureChoice } from './picture-choice.ts';
import { type PictureWishSource, pictureWishSource } from './picture-wish-source.ts';

const sources = new Map<string, PictureWishSource>();

/** The source for the tabs of one machine: the way is that machine's own (a device that reaches another machine another way is not asked about it). */
export const pictureWishSourceFor = (daemonId: string): PictureWishSource => {
  const known = sources.get(daemonId);
  if (known !== undefined) return known;
  const made = pictureWishSource({
    choice: pictureChoice.read,
    onChoice: pictureChoice.subscribe,
    carrier: () => linkModePort().carrierKind?.(daemonId),
    every: (work, milliseconds) => {
      const timer = setInterval(work, milliseconds);
      return () => clearInterval(timer);
    },
  });
  sources.set(daemonId, made);
  return made;
};

import { type ReferenceMedia, useReferenceSurface } from '@ferretry/app';
import type { LoadMedia } from 'durian-markdown/react/strict';
import { useMemo } from 'react';
import { mediaAddress } from '../../contract/media-addresses.ts';

/** Who reads the files a text shows: the surface's own reader. Without one, and for an address that names no file of the ferret's, nothing is asked. */
const loaderOf =
  (media: ReferenceMedia | undefined): LoadMedia =>
  async ({ url, role, signal }) => {
    // A list of pieces: the list may be the ferret's own file, and each piece it names is an address the player would ask for by itself.
    if (role === 'stream') return { refused: 'a film in pieces (.m3u8) is not played here: give the whole file' };
    const file = mediaAddress(url);
    if (file === null) return { refused: 'only a file of this ferret can be shown (media:name or @path)' };
    if (media === undefined) return { refused: "this page cannot read a ferret's files" };
    return await media.read(file, signal);
  };

/**
 * WHAT A PICTURE AND A PART ASK FOR THEIR FILE. Durian asks this before anything is loaded, hands it the address as it is written, and shows the reason
 * in the file's place when there is one. A text of strangers has no reader, whoever shows it: it fetches nothing.
 */
export function useMedia(ofStrangers: boolean): LoadMedia {
  const { media } = useReferenceSurface();
  const lent = ofStrangers ? undefined : media;
  return useMemo(() => loaderOf(lent), [lent]);
}

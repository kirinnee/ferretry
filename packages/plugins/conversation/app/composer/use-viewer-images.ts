import type { ViewerImage } from '@ferretry/app/ui';
import { useEffect } from 'react';
import { prefetchImageViewer } from '../image-viewer-piece.ts';
import { formatAttachmentSize } from './attachments.ts';
import type { PendingAttachment } from './pending-attachments.tsx';
import { plainName } from '../../contract/stored-file-names.ts';

/**
 * The pictures of the draft as the viewer shows them. A picture waiting in the draft may be tapped next, so the viewer it opens in is
 * fetched as soon as there is one (`image-viewer-piece.ts`).
 */
export function useViewerImages(entries: readonly PendingAttachment[]): readonly ViewerImage[] {
  const images = entries.flatMap(entry =>
    entry.objectUrl
      ? [
          {
            key: entry.localId,
            src: entry.objectUrl,
            failed: false,
            alt: plainName(entry.file.name),
            filename: entry.file.name,
            meta: formatAttachmentSize(entry.size ?? entry.file.size),
          },
        ]
      : [],
  );
  const hasPictures = images.length > 0;
  useEffect(() => {
    if (hasPictures) prefetchImageViewer();
  }, [hasPictures]);
  return images;
}

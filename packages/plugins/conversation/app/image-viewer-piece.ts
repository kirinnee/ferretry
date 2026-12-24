import { type ImageViewerProps, Loading } from '@ferretry/app/ui';
import { createElement } from 'react';
import { lazyPiece } from './lazy-piece.tsx';

/**
 * THE APP'S ONE PICTURE VIEWER, fetched when a picture is on screen and not before. The viewer opens by a tap, so its code (the
 * zoom and pan arithmetic, the toolbar, the keyboard) is not part of a chat's first load: a surface that draws a picture
 * calls {@link prefetchImageViewer} as it mounts, so by the time of a tap the chunk is already here and the tap shows no wait.
 * A tap that comes sooner (a slow connection) says "Opening the picture…" beside the picture until the viewer is here.
 * A chunk that cannot be fetched draws one small "could not load" line where the viewer would have been (`lazy-piece.tsx`).
 */
const loadImageViewer = () => import('@ferretry/app/ui/image-viewer').then(module => ({ default: module.ImageViewer }));

export const LazyImageViewer = lazyPiece<ImageViewerProps>(loadImageViewer, {
  // The viewer is opened by a tap, so a failed load can be closed again like the fork form.
  dismiss: props => props.onClose,
  fallback: createElement(Loading, { compact: true, kind: 'panel', label: 'Opening the picture…' }),
  what: 'the picture viewer',
});

/** Start fetching the viewer (a picture is on screen: it may be tapped next). Safe to call any number of times. */
export const prefetchImageViewer = (): void => {
  void LazyImageViewer.preload().catch(() => undefined);
};

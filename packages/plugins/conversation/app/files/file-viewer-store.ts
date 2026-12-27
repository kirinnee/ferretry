/**
 * WHICH STORED FILE IS OPEN BESIDE THE CHAT. One small store, so the thing that proves a `%attachment:` token (no view code)
 * and the panel that draws the file (`file-viewer-host.tsx`) need not know each other.
 */

import type { StoredFile } from '../../contract/index.ts';

export interface ViewerTarget {
  readonly daemon: string;
  readonly ferret: string;
  readonly file: StoredFile;
}

let current: ViewerTarget | undefined;
const listeners = new Set<() => void>();

const announce = (): void => {
  for (const listener of [...listeners]) listener();
};

/** Shows `target` beside the chat (one file at a time). */
export const openFileViewer = (target: ViewerTarget): void => {
  current = target;
  announce();
};

export const closeFileViewer = (): void => {
  if (current === undefined) return;
  current = undefined;
  announce();
};

export const fileViewerTarget = (): ViewerTarget | undefined => current;

export const subscribeFileViewer = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

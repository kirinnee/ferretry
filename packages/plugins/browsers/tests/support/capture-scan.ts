import type { CaptureRect, CaptureScan } from '../../daemon/worker/capture/fields.ts';

/** A look at a page that hides these places from everybody. */
export const scanOf = (rects: readonly CaptureRect[] = []): CaptureScan => {
  const cover = { rects, hides: [] };
  return { ...cover, person: cover, filled: rects.length > 0, holds: rects.length > 0 };
};

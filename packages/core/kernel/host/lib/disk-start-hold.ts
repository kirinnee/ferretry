import type { DiskSpace, MachineDiskHold } from '../../contract/ports/loop.ts';

const GB = 1024 ** 3;
/** New starts are held only while BOTH are low, the share of the disk and the room itself: 5 % of a big disk is plenty of room. */
const HOLD = { share: 0.05, bytes: 20 * GB };
/** The way back is a little higher, so a disk that hovers does not flap; again the lower of the two is enough. */
const RELEASE = { share: 0.06, bytes: 24 * GB };

/** The free bytes a line stands for on a disk of this size. */
const lineOn = (totalBytes: number, line: typeof HOLD): number => Math.min(totalBytes * line.share, line.bytes);

/** A pair from one snapshot that can be true; anything else is no opinion, never "no room" and never "room enough". */
export const usableDiskSpace = (space: DiskSpace | undefined): space is DiskSpace =>
  space !== undefined &&
  Number.isFinite(space.freeBytes) &&
  Number.isFinite(space.totalBytes) &&
  space.totalBytes > 0 &&
  space.freeBytes >= 0 &&
  space.freeBytes <= space.totalBytes;

/**
 * Whether a nearly full disk holds new starts: under 5 % AND under 20 GB free, until 6 % OR 24 GB are free again. An unusable reading is no
 * opinion, never a stale hold.
 */
export class DiskStartHold {
  private held = false;

  /** What is free and how much ends the hold, while it stands; `undefined` while it does not. */
  sample(space: DiskSpace | undefined): MachineDiskHold | undefined {
    if (!usableDiskSpace(space)) {
      this.held = false;
      return undefined;
    }
    const wantBytes = lineOn(space.totalBytes, RELEASE);
    this.held = space.freeBytes < (this.held ? wantBytes : lineOn(space.totalBytes, HOLD));
    return this.held ? Object.freeze({ freeBytes: space.freeBytes, wantBytes }) : undefined;
  }
}

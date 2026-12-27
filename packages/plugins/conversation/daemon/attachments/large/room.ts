import { KEEP_FREE_BYTES } from '../../../contract/index.ts';

/** `12 GB`, `9.4 GB`, `700 MB`: decimal units, whole numbers from ten up. */
export function sizeWords(bytes: number): string {
  if (bytes >= 1e9) {
    const value = bytes / 1e9;
    return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} GB`;
  }
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(0, Math.round(bytes / 1e3))} kB`;
}

/**
 * THE ROOM A FILE NEEDS. The disk keeps {@link KEEP_FREE_BYTES} free; what the other running uploads still have to write
 * counts as taken, so all running uploads count together. `free` is what the disk answered (`undefined` when it could not
 * be read: then nothing is refused, because a file must not be turned away on a guess).
 * Answers `undefined` when the bytes fit, else the one plain sentence, with what to do.
 */
export function roomRefusal(
  needed: number,
  free: number | undefined,
  reservedByOthers: number,
  keep: number = KEEP_FREE_BYTES,
): string | undefined {
  if (free === undefined) return undefined;
  const available = Math.max(0, free - reservedByOthers);
  if (needed + keep <= available) return undefined;
  return `This file needs ${sizeWords(needed)}. Only ${sizeWords(available)} are free, and Ferretry keeps ${sizeWords(keep)} free. Free some room on this computer, or send a smaller file.`;
}

import type { DiskSpace } from '../../contract/ports/loop.ts';

export const GB = 1024 ** 3;
/** A disk with this share free. 128 GB, a power of two, so the share comes out exactly as it went in; there 5 % is far under 20 GB. */
export const shareFree = (share: number, totalGb = 128): DiskSpace => ({
  freeBytes: share * totalGb * GB,
  totalBytes: totalGb * GB,
});

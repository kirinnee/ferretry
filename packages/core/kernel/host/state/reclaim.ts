import { edenGC } from 'bun:jsc';

/**
 * Lets the runtime free what the slice that just ended allocated (CORE-76). A journal's upgrade parses, steps and
 * re-encodes hundreds of thousands of small records and every one of them is dead by the end of its slice, but the
 * collector does not run when the slice ends: it waits until the garbage reaches a share of the whole LIVE heap. In a
 * daemon with a large heap that share is hundreds of MiB, so a 64 MiB journal measured +300..900 MiB of RSS for nothing
 * it kept. Collecting the young generation per slice keeps the cost of the upgrade at about one slice, whatever the heap
 * (measured: +8 MiB beside 500 MiB and beside 1.5 GiB of live heap, a slice under 11 ms). It frees only unreachable
 * objects, so it can never change what the upgrade or any other code sees.
 */
export function reclaimSlice(): void {
  edenGC();
}

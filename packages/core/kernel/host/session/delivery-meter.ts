/**
 * What one session has proved about how fast its peer takes bytes, and the record size that follows.
 *
 * A record is only heard when ALL of it has arrived, and the browser closes a socket that has heard nothing for
 * a few seconds. On a slow or lossy link a 64 KiB record can take longer than that to cross, so it can never be
 * heard and the answer is never delivered. A record that crosses in about a second always is. The size is
 * therefore chosen from the rate THIS session has delivered, with no new frame on the wire: the peer already
 * returns credit for every frame it has consumed, and credit says when the oldest frames outstanding arrived.
 *
 * Nothing is measured until the first credit, so every part starts at {@link PART_FLOOR_BYTES}; a fast path
 * (a relay a few milliseconds away) is measured within about one round trip and grows to the largest record.
 */

import { MAX_PLAINTEXT_BYTES } from './wire/constants.ts';

/** The smallest part: a record this size crosses a 64 kbps link with 10% loss between two browser heartbeats. */
export const PART_FLOOR_BYTES = 4_096;

/** How long one part should take to cross at the rate this session has delivered. */
const PART_TARGET_MS = 1_000;

interface SentFrame {
  readonly at: number;
  readonly bytes: number;
}

export class DeliveryMeter {
  readonly #outstanding: SentFrame[] = [];
  /** Bytes per millisecond of the latest credit round, or `undefined` before the first. */
  #rate: number | undefined;

  /** A sealed frame went to the carrier. */
  sent(at: number, bytes: number): void {
    this.#outstanding.push({ at, bytes });
  }

  /** The peer returned credit for `frames`: the oldest that many outstanding frames have been consumed. */
  credited(at: number, frames: number): void {
    const delivered = this.#outstanding.splice(0, Math.max(0, Math.min(frames, this.#outstanding.length)));
    const oldest = delivered[0];
    if (oldest === undefined) return;
    const bytes = delivered.reduce((sum, frame) => sum + frame.bytes, 0);
    this.#rate = bytes / Math.max(1, at - oldest.at);
  }

  /** The largest record this session should cut now. */
  partBytes(): number {
    if (this.#rate === undefined) return PART_FLOOR_BYTES;
    return Math.min(MAX_PLAINTEXT_BYTES, Math.max(PART_FLOOR_BYTES, Math.floor(this.#rate * PART_TARGET_MS)));
  }
}

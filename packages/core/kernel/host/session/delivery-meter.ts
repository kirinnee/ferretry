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
  /** More was still queued behind this frame when it left, so the link, not the sender, set when the next one went. */
  readonly busy: boolean;
}

export class DeliveryMeter {
  readonly #outstanding: SentFrame[] = [];
  /** Bytes per millisecond of the latest credit round, or `undefined` before the first. */
  #rate: number | undefined;

  /**
   * A frame that counts against the window went to the carrier: the handshake answer, every record. `busy` is
   * whether more was queued behind it. A frame that left alone (a small answer, the last part of a big one) may
   * have waited for nobody for as long as it likes, so what it says about the link is nothing.
   */
  sent(at: number, bytes: number, busy: boolean): void {
    this.#outstanding.push({ at, bytes, busy });
  }

  /**
   * The peer returned credit for `frames`: the oldest that many outstanding frames have been consumed. The rate
   * is read only from the frames that left while the queue was busy; a round with none (all idle) keeps the rate,
   * so a minute of small answers before a big read cannot read as a link that moves bytes by the minute.
   */
  credited(at: number, frames: number): void {
    const delivered = this.#outstanding.splice(0, Math.max(0, Math.min(frames, this.#outstanding.length)));
    const busy = delivered.filter(frame => frame.busy);
    const oldest = busy[0];
    if (oldest === undefined) return;
    const bytes = busy.reduce((sum, frame) => sum + frame.bytes, 0);
    this.#rate = bytes / Math.max(1, at - oldest.at);
  }

  /** The largest record this session should cut now. */
  partBytes(): number {
    if (this.#rate === undefined) return PART_FLOOR_BYTES;
    return Math.min(MAX_PLAINTEXT_BYTES, Math.max(PART_FLOOR_BYTES, Math.floor(this.#rate * PART_TARGET_MS)));
  }
}

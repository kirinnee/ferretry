import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { encodePictureChunks, nextPictureSerial } from '../../contract/index.ts';

/** About 15 pictures a second at most: enough to feel live, cheap on a link (the browser's own pace). */
export const MIN_PICTURE_INTERVAL_MS = 66;
/** How often a held picture asks whether the viewer's stream has room. */
const ROOM_POLL_MS = 16;

/** One picture, as the policy holds it: the worker's JPEG and the phone's shape when it was taken. */
export interface PhonePicture {
  readonly width: number;
  readonly height: number;
  readonly jpeg: Uint8Array;
}

/** What a viewer's stream offers the policy: `send` answers how many bytes it took (0 or undefined: none), `buffered` what waits. */
export interface PictureSink {
  send(chunk: Uint8Array): number | undefined;
  buffered(): number;
}

/**
 * THE PICTURE RULES, ONE VIEWER (the browser's, kept): **newest wins, memory is bounded.** A viewer holds at most ONE
 * picture waiting; a newer one replaces it, so a slow viewer never gets a queue and never sees an old screen late. Pictures
 * leave at most once every `MIN_PICTURE_INTERVAL_MS`, and only into a stream with nothing already buffered. A picture the
 * transport dropped part-way is NOT lost: it stays the waiting picture and is sent again whole under a new serial (unless a
 * newer one has taken its place), because the viewer never had it.
 */
export class NewestPicture {
  #waiting: PhonePicture | undefined;
  #timer: Cancel | undefined;
  #lastSentAt: number | undefined;
  #serial = 0;
  #closed = false;
  /** Pictures a newer one replaced before they were sent: an honest count of how far behind the viewer ran. */
  dropped = 0;

  constructor(
    private readonly sink: PictureSink,
    private readonly clock: Pick<Clock, 'after' | 'nowMs'>,
  ) {}

  offer(picture: PhonePicture): void {
    if (this.#closed) return;
    if (this.#waiting !== undefined) this.dropped += 1;
    this.#waiting = picture;
    this.#schedule(0);
  }

  /** The viewer is gone: nothing is held and nothing is sent again. */
  close(): void {
    this.#closed = true;
    this.#waiting = undefined;
    this.#timer?.();
    this.#timer = undefined;
  }

  /** What is held now, for tests and the doctor: never more than one. */
  get waiting(): number {
    return this.#waiting === undefined ? 0 : 1;
  }

  #schedule(floor: number): void {
    if (this.#timer !== undefined || this.#waiting === undefined || this.#closed) return;
    const due = this.#lastSentAt === undefined ? 0 : this.#lastSentAt + MIN_PICTURE_INTERVAL_MS - this.clock.nowMs();
    this.#timer = this.clock.after(milliseconds(Math.max(floor, due, 0)), () => {
      this.#timer = undefined;
      this.#flush();
    });
  }

  #flush(): void {
    const picture = this.#waiting;
    if (picture === undefined || this.#closed) return;
    if (this.sink.buffered() > 0) {
      this.#schedule(ROOM_POLL_MS);
      return;
    }
    const chunks = encodePictureChunks(this.#serial, picture.width, picture.height, picture.jpeg);
    this.#serial = nextPictureSerial(this.#serial);
    // A picture that cannot be chunked can never be sent: drop it, or it would be retried for ever.
    if (chunks.length === 0) {
      this.#waiting = undefined;
      return;
    }
    for (const chunk of chunks) {
      const taken = this.sink.send(chunk);
      if (taken === undefined || taken === 0) {
        this.#schedule(ROOM_POLL_MS);
        return;
      }
    }
    if (this.#waiting === picture) this.#waiting = undefined;
    this.#lastSentAt = this.clock.nowMs();
    this.#schedule(0);
  }
}

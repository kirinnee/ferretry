import type { ByteLink } from '../../contract/index.ts';

/** More than this waiting in the lane's outbox means the daemon is not reading: the link is faulted rather than grown. */
const OUTBOX_MAX_BYTES = 1024 * 1024;

interface Sending {
  readonly bytes: Uint8Array;
  offset: number;
  readonly done?: (sent: boolean) => void;
}

/**
 * THE WORKER'S ONE WRITER ON THE PHONES LANE. A channel frame must go out whole and in order, so one frame is in flight at a time;
 * between frames, small messages go first (a result or a list is never stuck behind a megabyte), then the oldest waiting picture.
 * A phone has at most ONE picture waiting: its capture loop does not make the next until `picture()` says the last one has left
 * the lane, so pictures never queue. What cannot be sent (the lane ended, or the messages waiting passed {@link OUTBOX_MAX_BYTES})
 * resolves `false` and, for the second, tells the caller to fault the link.
 */
export class LaneWriter {
  readonly #messages: Uint8Array[] = [];
  #messageBytes = 0;
  readonly #pictures = new Map<string, { bytes: Uint8Array; done: (sent: boolean) => void }>();
  #sending: Sending | undefined;
  #over = false;
  readonly #cancels: (() => void)[];

  constructor(
    private readonly lane: ByteLink,
    private readonly fault: (sentence: string) => void,
  ) {
    this.#cancels = [lane.onWritable(() => this.#pump())];
  }

  message(frame: Uint8Array): void {
    if (this.#over) return;
    if (this.#messageBytes + frame.length > OUTBOX_MAX_BYTES) {
      this.fault('The daemon is not reading this worker’s messages.');
      return;
    }
    this.#messages.push(frame);
    this.#messageBytes += frame.length;
    this.#pump();
  }

  /** Resolves `true` once the whole picture has left the lane, `false` if it never will. Replaces a picture of the same phone not yet started. */
  picture(phone: string, frame: Uint8Array): Promise<boolean> {
    if (this.#over) return Promise.resolve(false);
    return new Promise(done => {
      this.#pictures.get(phone)?.done(false);
      this.#pictures.set(phone, { bytes: frame, done });
      this.#pump();
    });
  }

  /** Drops a phone's waiting picture (it closed). A picture already going out finishes: a frame cannot be cut. */
  drop(phone: string): void {
    this.#pictures.get(phone)?.done(false);
    this.#pictures.delete(phone);
  }

  end(): void {
    if (this.#over) return;
    this.#over = true;
    for (const cancel of this.#cancels) cancel();
    this.#messages.length = 0;
    this.#messageBytes = 0;
    this.#sending?.done?.(false);
    this.#sending = undefined;
    for (const waiting of this.#pictures.values()) waiting.done(false);
    this.#pictures.clear();
  }

  #next(): Sending | undefined {
    const message = this.#messages.shift();
    if (message !== undefined) {
      this.#messageBytes -= message.length;
      return { bytes: message, offset: 0 };
    }
    const first = this.#pictures.entries().next();
    if (first.done === true) return undefined;
    const [phone, picture] = first.value;
    this.#pictures.delete(phone);
    return { bytes: picture.bytes, offset: 0, done: picture.done };
  }

  #pump(): void {
    for (;;) {
      if (this.#over) return;
      this.#sending ??= this.#next();
      const sending = this.#sending;
      if (sending === undefined) return;
      const taken = this.lane.write(sending.bytes.subarray(sending.offset));
      if (taken <= 0) return;
      sending.offset += taken;
      if (sending.offset >= sending.bytes.length) {
        this.#sending = undefined;
        sending.done?.(true);
      }
    }
  }
}

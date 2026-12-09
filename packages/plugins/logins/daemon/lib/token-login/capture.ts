import { signInUrlIn, tokenIn } from './recognise.ts';

/** The whole of what this reader ever holds of the child's output: the most recent 4 KiB, as bytes. */
export const CAPTURE_BYTES = 4_096;

export interface CaptureSinks {
  /** The sign-in URL, once. */
  readonly url: (url: string) => void;
  /** The token, once. The receiver owns it from here: this reader keeps no copy. */
  readonly token: (token: string) => void;
}

/**
 * The reader of one `setup-token` child's output.
 *
 * - **Bounded**: a sliding window of {@link CAPTURE_BYTES} bytes, no more, whatever the child prints.
 * - **Two recognisers** ({@link signInUrlIn}, {@link tokenIn}); each fires at most once; nothing else is kept or reported.
 * - **Zeroed**: the window is overwritten with zeros when the token is found, and on {@link dispose} (exit, timeout,
 *   cancel). Honest limit (G): a JavaScript string cannot be wiped, so the decoded copy a scan makes lives until the
 *   garbage collector takes it; what this removes is the long-lived byte buffer.
 * - **stderr is counted, never stored**: {@link countStderr} adds a length and nothing else. (Under a pty the child's
 *   stderr is merged into the same stream, so this counts only the wrapper's own.)
 */
export class TokenOutputReader {
  readonly #window = new Uint8Array(CAPTURE_BYTES);
  #length = 0;
  #seenUrl = false;
  #seenToken = false;
  #ended = false;
  #stderrBytes = 0;

  constructor(private readonly sinks: CaptureSinks) {}

  /** How many bytes of stderr went by. */
  get stderrBytes(): number {
    return this.#stderrBytes;
  }

  countStderr(bytes: number): void {
    this.#stderrBytes += bytes;
  }

  feed(chunk: Uint8Array): void {
    if (this.#ended) return;
    const kept = chunk.length > CAPTURE_BYTES ? chunk.subarray(chunk.length - CAPTURE_BYTES) : chunk;
    const overflow = this.#length + kept.length - CAPTURE_BYTES;
    if (overflow > 0) {
      this.#window.copyWithin(0, overflow, this.#length);
      this.#window.fill(0, this.#length - overflow);
      this.#length -= overflow;
    }
    this.#window.set(kept, this.#length);
    this.#length += kept.length;
    const text = new TextDecoder().decode(this.#window.subarray(0, this.#length));
    if (!this.#seenUrl) {
      const url = signInUrlIn(text);
      if (url !== undefined) {
        this.#seenUrl = true;
        this.sinks.url(url);
      }
    }
    if (!this.#seenToken) {
      const token = tokenIn(text);
      if (token !== undefined) {
        this.#seenToken = true;
        this.dispose();
        this.sinks.token(token);
      }
    }
  }

  /** Overwrite the window and stop reading. Safe to call twice. */
  dispose(): void {
    this.#window.fill(0);
    this.#length = 0;
    this.#ended = true;
  }
}

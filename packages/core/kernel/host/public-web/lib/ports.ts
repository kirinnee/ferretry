import type { Clock } from '../../../contract/ports/clock.ts';

export interface WebReply {
  readonly status: number;
  readonly headers: readonly string[];
  /** Actual plaintext bytes through the final header terminator, including the status line. */
  readonly headerBytes: number;
  readonly body: AsyncIterable<Uint8Array>;
  close(): void;
}

/** IO is deliberately below the public-address decision; exchange must connect only to the supplied address. */
export interface PublicWebIO {
  readonly clock: Clock;
  resolve(name: string): Promise<readonly string[]>;
  exchange(input: {
    readonly url: URL;
    readonly address: string;
    readonly accept: string;
    readonly maxHeaderBytes: number;
    readonly signal: AbortSignal;
  }): Promise<WebReply>;
  decode(encoding: string, body: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array>;
}

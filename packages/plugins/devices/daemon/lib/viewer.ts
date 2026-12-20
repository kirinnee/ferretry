import type { SocketDownstream, SocketFrame, SocketHandler } from '@ferretry/kernel/contract';
import { PhoneRefused, PHONE_REFUSALS, VIEWER_INPUT_MAX_BYTES, ViewerInputSchema } from '../../contract/index.ts';
import { HOST_VIEWER, type PhoneService, type ViewerHandle, type ViewerId } from './phones.ts';

/** The closes a viewer's stream can end with. */
const VIEWER_CLOSES = {
  normal: 1000,
  badInput: 4400,
} as const;

/**
 * One screen watching one phone: pictures flow down (newest wins, `NewestPicture`), a person's touch, keys and typing flow up as
 * small JSON messages. FAIL CLOSED: a binary frame, an oversized one, JSON that is not an input, or an input the service
 * refuses for a reason other than "the worker is behind" closes the stream with a sentence. A phone that ends ends the stream.
 * Neither direction is logged or kept.
 */
export class PhoneViewer implements SocketHandler {
  #handle: ViewerHandle | undefined;
  #closed = false;

  constructor(
    private readonly service: PhoneService,
    private readonly worker: string,
    private readonly phone: string,
    private readonly downstream: SocketDownstream,
    private readonly viewer: ViewerId = HOST_VIEWER,
  ) {}

  async open(): Promise<void> {
    try {
      this.#handle = this.service.attach(this.worker, this.phone, {
        sink: { send: chunk => this.downstream.send(chunk), buffered: () => this.downstream.bufferedBytes() },
        ended: sentence => this.#end(VIEWER_CLOSES.normal, sentence),
      });
    } catch (error) {
      this.#end(1008, error instanceof PhoneRefused ? error.message : 'This phone cannot be watched right now.');
    }
  }

  fromClient(frame: SocketFrame): void {
    if (this.#closed) return;
    if (typeof frame !== 'string' || frame.length > VIEWER_INPUT_MAX_BYTES) {
      this.#end(VIEWER_CLOSES.badInput, 'Send touch, keys and text as small JSON messages.');
      return;
    }
    let parsed: ReturnType<typeof ViewerInputSchema.safeParse> | undefined;
    try {
      parsed = ViewerInputSchema.safeParse(JSON.parse(frame));
    } catch {
      parsed = undefined;
    }
    if (parsed?.success !== true) {
      this.#end(VIEWER_CLOSES.badInput, 'That was not a touch, a key or text.');
      return;
    }
    try {
      this.service.input(this.worker, this.phone, 'person', parsed.data, this.viewer);
    } catch (error) {
      // A worker that is behind drops this one input (the next touch is newer); anything else ends the stream with its sentence.
      if (error instanceof PhoneRefused && error.refusal === PHONE_REFUSALS.busy) return;
      this.#end(1008, error instanceof PhoneRefused ? error.message : 'The phone cannot take input right now.');
    }
  }

  close(): void {
    this.#closed = true;
    this.#handle?.detach();
  }

  #end(code: number, sentence: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#handle?.detach();
    this.downstream.close(code, sentence.slice(0, 120));
  }
}

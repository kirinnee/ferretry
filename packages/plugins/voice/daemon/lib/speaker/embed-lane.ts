import type { SpeakerEmbedder } from '../../../contract/speaker.ts';

/**
 * THE ONE PLACE A STREAM'S EMBEDS GO THROUGH. `embed` runs one at a time, after the model has loaded (`load`); `embedNow` does not wait
 * behind that queue. `embedder` is read at each call and says `undefined` when the lock is not running, which fails the embed.
 */
export class EmbedLane {
  private ready: Promise<void> = Promise.resolve();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly embedder: () => SpeakerEmbedder | undefined) {}

  /** The model's loading: every embed waits for it. */
  load(ready: Promise<void>): void {
    this.ready = ready;
  }

  /** Every embed of the stream goes through here, one at a time, after the model has loaded. */
  embed(samples: Float32Array): Promise<Float32Array> {
    const run = this.queue.then(async () => {
      await this.ready;
      return await this.now(samples);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * An embed that does NOT wait behind the queue: the end of a turn (its last window, the stretch of stage 2) is the one place a
   * wait is felt, and the embedder's own thread takes them in the order they arrive.
   */
  async embedNow(samples: Float32Array): Promise<Float32Array> {
    await this.ready;
    return await this.now(samples);
  }

  private async now(samples: Float32Array): Promise<Float32Array> {
    const embedder = this.embedder();
    if (embedder === undefined) throw new Error('speaker lock is not running');
    return await embedder.embed(samples);
  }
}

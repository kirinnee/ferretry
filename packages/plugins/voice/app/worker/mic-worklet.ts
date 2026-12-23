/**
 * THE MICROPHONE'S AUDIO WORKLET (voice mode, Chrome and Edge): it copies the microphone off the page's main thread, in blocks of
 * 2048 samples, and posts each block with the audio time at which it ENDED (`currentTime` plus the length of the last piece), so a
 * page that is held up reads late blocks whole instead of finding sound written over. With no input it posts silence, as the
 * ScriptProcessor reader does. Built by Vite to `/assets/mic-worklet-<hash>.js` (`mic-worklet-assets.ts` names it) and loaded by
 * `audioWorklet.addModule()` through the `fy-worker` policy. It has no `import`: an older Safari may not load one, and it must
 * stay one self-contained script.
 */

/** The worklet scope's globals, which the page's DOM typings do not name. */
declare const currentTime: number;
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: new () => object): void;
declare class AudioWorkletProcessor {
  readonly port: {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    onmessage: ((event: { readonly data: { readonly taken: number } }) => void) | null;
  };
}

const BLOCK = 2048;
/**
 * THE LIMIT FOR A HUNG PAGE. The page tells how many blocks it has TAKEN (`{ taken }`, after each); no more than this many are posted
 * beyond that, so what sits in the port is never more than this. The rest wait HERE, and only the newest KEEP_S seconds of them: a
 * page that comes back after 30 s gets the first few blocks it was owed and then the last 5 s, nothing between (the page reads the
 * hole), and it never holds more than about 0.4 MB of this for any hang.
 */
const WINDOW = 8;
/** The page drops a block older than this anyway (`STALE_S` in `mic-source.ts`), so older ones are not kept. */
const KEEP_S = 5;

class FyMic extends AudioWorkletProcessor {
  private block = new Float32Array(BLOCK);
  private filled = 0;
  /** Blocks posted, and blocks the page says it has taken. */
  private sent = 0;
  private taken = 0;
  private readonly waiting: { samples: Float32Array; end: number }[] = [];
  private readonly keep = Math.ceil((KEEP_S * sampleRate) / BLOCK);

  constructor() {
    super();
    this.port.onmessage = event => {
      this.taken = event.data.taken;
      this.flush();
    };
  }

  private flush(): void {
    while (this.waiting.length > 0 && this.sent - this.taken < WINDOW) {
      const block = this.waiting.shift() as { samples: Float32Array; end: number };
      this.port.postMessage(block, [block.samples.buffer]);
      this.sent += 1;
    }
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    const length = input?.length ?? 128;
    let at = 0;
    while (at < length) {
      const take = Math.min(BLOCK - this.filled, length - at);
      if (input === undefined) this.block.fill(0, this.filled, this.filled + take);
      else this.block.set(input.subarray(at, at + take), this.filled);
      this.filled += take;
      at += take;
      if (this.filled === BLOCK) {
        // The block ended where the piece just copied ended: this quantum's start plus what was consumed of it.
        this.waiting.push({ samples: this.block, end: currentTime + at / sampleRate });
        if (this.waiting.length > this.keep) this.waiting.shift();
        this.block = new Float32Array(BLOCK);
        this.filled = 0;
        this.flush();
      }
    }
    return true;
  }
}

registerProcessor('fy-mic', FyMic);

export {};

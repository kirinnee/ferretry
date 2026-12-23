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
  readonly port: { postMessage(message: unknown, transfer?: Transferable[]): void };
}

const BLOCK = 2048;

class FyMic extends AudioWorkletProcessor {
  private block = new Float32Array(BLOCK);
  private filled = 0;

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
        this.port.postMessage({ samples: this.block, end: currentTime + at / sampleRate }, [this.block.buffer]);
        this.block = new Float32Array(BLOCK);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('fy-mic', FyMic);

export {};

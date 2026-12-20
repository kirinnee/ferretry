import { PICTURE_CHUNK_HEADER_BYTES, PICTURE_CHUNK_VERSION } from '../../contract/index.ts';

/** One whole picture, as the viewer paints it. */
export interface PhonePicture {
  readonly serial: number;
  readonly width: number;
  readonly height: number;
  readonly jpeg: Uint8Array;
}

/** A picture is at most 1 MiB on the daemon (`MAX_OPEN_PHONES` note in the contract); a header claiming more is not one. */
const MAX_PICTURE_BYTES = 1024 * 1024;

/**
 * Puts the daemon's picture chunks back together (the layout is `contract/picture.ts`). A chunk the reader cannot place — a
 * hole where a backed-up frame was dropped, another picture's serial, a header that lies — discards the picture in hand and
 * waits for the next offset-0 chunk, which is the newest picture sent again. Total: it never throws, and a picture is handed
 * back only when every byte of it arrived, in order.
 */
export class PictureReader {
  #serial = -1;
  #width = 0;
  #height = 0;
  #buffer: Uint8Array | undefined;
  #received = 0;

  /** The picture this chunk completes, or `undefined` (not finished yet, or the chunk was dropped). */
  push(chunk: Uint8Array): PhonePicture | undefined {
    if (chunk.length <= PICTURE_CHUNK_HEADER_BYTES || chunk[0] !== PICTURE_CHUNK_VERSION) return this.#drop();
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const serial = view.getUint32(1, false);
    const width = view.getUint16(5, false);
    const height = view.getUint16(7, false);
    const total = view.getUint32(9, false);
    const offset = view.getUint32(13, false);
    const length = view.getUint32(17, false);
    if (
      length !== chunk.length - PICTURE_CHUNK_HEADER_BYTES ||
      total < 1 ||
      total > MAX_PICTURE_BYTES ||
      width < 1 ||
      height < 1
    ) {
      return this.#drop();
    }
    if (offset === 0) {
      this.#serial = serial;
      this.#width = width;
      this.#height = height;
      this.#buffer = new Uint8Array(total);
      this.#received = 0;
    }
    const buffer = this.#buffer;
    if (
      buffer === undefined ||
      serial !== this.#serial ||
      offset !== this.#received ||
      offset + length > buffer.length
    ) {
      return this.#drop();
    }
    buffer.set(chunk.subarray(PICTURE_CHUNK_HEADER_BYTES), offset);
    this.#received += length;
    if (this.#received < buffer.length) return undefined;
    this.#buffer = undefined;
    return { serial: this.#serial, width: this.#width, height: this.#height, jpeg: buffer };
  }

  #drop(): undefined {
    this.#buffer = undefined;
    this.#received = 0;
    return undefined;
  }
}

import { describe, expect, it } from 'bun:test';
import { encodePictureChunks, PICTURE_CHUNK_HEADER_BYTES } from '../../../contract/index.ts';
import { PictureReader } from '../../../app/lib/picture-reader.ts';

const jpeg = (length: number): Uint8Array => Uint8Array.from({ length }, (_, index) => index % 251);

describe('the picture reader', () => {
  it('hands back a picture once every chunk of it arrived, byte for byte', () => {
    const chunks = encodePictureChunks(7, 360, 720, jpeg(250), PICTURE_CHUNK_HEADER_BYTES + 100);
    expect(chunks.length).toBe(3);
    const reader = new PictureReader();
    expect(reader.push(chunks[0] as Uint8Array)).toBeUndefined();
    expect(reader.push(chunks[1] as Uint8Array)).toBeUndefined();
    const picture = reader.push(chunks[2] as Uint8Array);
    expect(picture).toMatchObject({ serial: 7, width: 360, height: 720 });
    expect(Array.from(picture?.jpeg ?? [])).toEqual(Array.from(jpeg(250)));
  });

  it('drops a picture with a hole and takes the next one that starts at offset 0', () => {
    const lost = encodePictureChunks(1, 10, 20, jpeg(300), PICTURE_CHUNK_HEADER_BYTES + 100);
    const next = encodePictureChunks(2, 10, 20, jpeg(50));
    const reader = new PictureReader();
    expect(reader.push(lost[0] as Uint8Array)).toBeUndefined();
    // chunk 1 never arrived: chunk 2's offset disagrees with what was received
    expect(reader.push(lost[2] as Uint8Array)).toBeUndefined();
    expect(reader.push(next[0] as Uint8Array)?.serial).toBe(2);
  });

  it('ignores a middle chunk that has no picture to join, and one from another serial', () => {
    const a = encodePictureChunks(1, 10, 20, jpeg(300), PICTURE_CHUNK_HEADER_BYTES + 100);
    const b = encodePictureChunks(2, 10, 20, jpeg(300), PICTURE_CHUNK_HEADER_BYTES + 100);
    const reader = new PictureReader();
    expect(reader.push(a[1] as Uint8Array)).toBeUndefined();
    reader.push(a[0] as Uint8Array);
    expect(reader.push(b[1] as Uint8Array)).toBeUndefined();
    // the damaged picture is gone: its own next chunk no longer completes it
    expect(reader.push(a[1] as Uint8Array)).toBeUndefined();
  });

  it('refuses a header that lies: short, wrong version, wrong length, empty, oversize or a chunk past the end', () => {
    const [good] = encodePictureChunks(1, 10, 20, jpeg(40));
    const reader = new PictureReader();
    expect(reader.push(new Uint8Array(5))).toBeUndefined();
    const wrongVersion = Uint8Array.from(good as Uint8Array);
    wrongVersion[0] = 9;
    expect(reader.push(wrongVersion)).toBeUndefined();
    expect(reader.push((good as Uint8Array).subarray(0, 30))).toBeUndefined();
    const oversize = Uint8Array.from(good as Uint8Array);
    new DataView(oversize.buffer).setUint32(9, 2 * 1024 * 1024, false);
    expect(reader.push(oversize)).toBeUndefined();
    const noSize = Uint8Array.from(good as Uint8Array);
    new DataView(noSize.buffer).setUint16(5, 0, false);
    expect(reader.push(noSize)).toBeUndefined();
    const past = Uint8Array.from(good as Uint8Array);
    new DataView(past.buffer).setUint32(9, 10, false);
    expect(reader.push(past)).toBeUndefined();
    // and a whole good picture still works afterwards
    expect(reader.push(good as Uint8Array)?.serial).toBe(1);
  });
});

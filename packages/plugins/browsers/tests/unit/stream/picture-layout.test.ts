import { describe, it } from 'bun:test';
import should from 'should';
import {
  isPictureLayout,
  pictureLayoutOf,
  readPictureLayout,
  withPictureLayout,
} from '../../../contract/wire/picture-layout.ts';

/** A tiny JPEG: start of image, one APPn segment, end of image. */
const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9);

describe('the layout size written into a picture', () => {
  it('should write the size as a comment right after the start of the image and leave every other byte as it was', () => {
    // Act
    const written = withPictureLayout(jpeg, { width: 390, height: 844 });

    // Assert
    should([...written.subarray(0, 2)]).deepEqual([0xff, 0xd8]);
    should([...written.subarray(2, 4)]).deepEqual([0xff, 0xfe]);
    should(written.byteLength).equal(jpeg.byteLength + 11);
    should([...written.subarray(13)]).deepEqual([...jpeg.subarray(2)]);
    should(readPictureLayout(written)).deepEqual({ width: 390, height: 844 });
  });

  it('should read the size back whatever view of a larger buffer the picture is', () => {
    // Arrange
    const written = withPictureLayout(jpeg, { width: 1920, height: 1200 });
    const pooled = new Uint8Array(written.byteLength + 9);
    pooled.set(written, 5);

    // Assert
    should(readPictureLayout(pooled.subarray(5, 5 + written.byteLength))).deepEqual({ width: 1920, height: 1200 });
  });

  it('should say nothing for a picture that says none, and never lose a frame over a label', () => {
    // Assert
    should(readPictureLayout(jpeg)).be.undefined();
    should(readPictureLayout(Uint8Array.of(1, 2, 3))).be.undefined();
    should(withPictureLayout(Uint8Array.of(1, 2, 3), { width: 1, height: 1 })).deepEqual(Uint8Array.of(1, 2, 3));
    should(withPictureLayout(jpeg, { width: 0, height: 5 })).equal(jpeg);
    should(withPictureLayout(jpeg, { width: 70_000, height: 5 })).equal(jpeg);
    should(withPictureLayout(jpeg, { width: 10.5, height: 5 })).equal(jpeg);
  });

  it('should not read a size that cannot be one', () => {
    // Arrange
    const zero = Uint8Array.from(withPictureLayout(jpeg, { width: 5, height: 5 }));
    zero[9] = 0;
    zero[10] = 0;

    // Assert
    should(readPictureLayout(zero)).be.undefined();
  });

  it('should take only whole sides of two bytes, from a screen that names its size', () => {
    // Assert
    should(isPictureLayout({ width: 1, height: 65_535 })).be.true();
    should(isPictureLayout({ width: 0, height: 5 })).be.false();
    should(pictureLayoutOf({ width: 390, height: 844 })).deepEqual({ width: 390, height: 844 });
    should(pictureLayoutOf({ width: '390', height: 844 })).be.undefined();
    should(pictureLayoutOf({ width: 390 })).be.undefined();
    should(pictureLayoutOf(null)).be.undefined();
    should(pictureLayoutOf('390x844')).be.undefined();
  });
});

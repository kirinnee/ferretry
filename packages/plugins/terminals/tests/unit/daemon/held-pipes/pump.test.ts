import { describe, it } from 'bun:test';
import should from 'should';
import { LineCursor } from '../../../../daemon/lib/held-pipes/line-cursor.ts';
import { drain, pumpLines } from '../../../../daemon/lib/held-pipes/pump.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const streamOf = (...pieces: string[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const piece of pieces) controller.enqueue(bytes(piece));
      controller.close();
    },
  });
const broken = (...pieces: string[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const piece of pieces) controller.enqueue(bytes(piece));
      controller.error(new Error('broken pipe'));
    },
  });

describe('drain', () => {
  it('should read a stream to its end and keep nothing', async () => {
    await drain(streamOf('a', 'b'));
  });

  it('should treat a broken stream as its end, never throw', async () => {
    await drain(broken('a'));
  });
});

describe('pumpLines', () => {
  const run = async (stream: ReadableStream<Uint8Array>, max = 100, stopped: () => boolean = () => false) => {
    const lines: string[] = [];
    let tooLong = 0;
    await pumpLines(
      stream,
      new LineCursor(0, max),
      {
        lines: (data, offset) => lines.push(`${new TextDecoder().decode(data)}@${offset}`),
        tooLong: () => {
          tooLong += 1;
        },
      },
      stopped,
    );
    return { lines, tooLong };
  };

  it('should hand on whole lines with the offset after them and hold half a line until its end arrives', async () => {
    const out = await run(streamOf('a\nb', 'c\nd'));

    should(out.lines).deepEqual(['a\n@2', 'bc\n@5']);
  });

  it('should say a line grew past the bound', async () => {
    const out = await run(streamOf('abcdefgh'), 4);

    should(out.tooLong).equal(1);
    should(out.lines).deepEqual([]);
  });

  it('should stop reading when it is told to, and end quietly on a broken stream', async () => {
    const stopped = await run(streamOf('a\n', 'b\n'), 100, () => true);
    const failed = await run(broken('a\n'));

    should(stopped.lines).deepEqual([]);
    should(failed.lines).deepEqual([]);
  });
});

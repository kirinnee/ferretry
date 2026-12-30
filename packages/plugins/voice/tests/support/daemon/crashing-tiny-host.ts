/**
 * A VOICE HOST IN WHICH THE REAL TINYASR LIBRARY REALLY CRASHES: it speaks the host's frames, loads the library this repository carries, and hands it a
 * model that is none when it is asked for words. What a fault in somebody else's code does to its process is then no guess.
 */
import { writeSync } from 'node:fs';
import { TINY_LIBRARY_PATH } from '../../../daemon/adapters/tiny-library-path.ts';
import { encodeFrame, FrameReader } from '../../../daemon/lib/native/frames.ts';
import { openTiny } from '../../../daemon/worker/tiny-ffi.ts';

const reader = new FrameReader();
for await (const chunk of Bun.stdin.stream())
  for (const { message } of reader.push(chunk)) {
    const request = message as { id: number; kind: string };
    if (request.kind === 'transcribe')
      openTiny(TINY_LIBRARY_PATH ?? '').hear({ at: 8 }, new Float32Array(16_000), 'en', 4);
    writeSync(3, encodeFrame({ id: request.id, ok: true, kind: request.kind }));
  }

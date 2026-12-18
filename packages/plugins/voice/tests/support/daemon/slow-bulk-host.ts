import { appendFileSync, writeSync } from 'node:fs';
import { encodeFrame, FrameReader } from '../../../daemon/lib/native/frames.ts';

/**
 * A SLOW STAND-IN FOR THE VOICE HOST'S BULK LANE, for the test that proves the daemon never has more than its window of chunks
 * unanswered. It answers a download's `bulk.put.chunk` only after `delayMs`, and writes the most chunks it ever held
 * unanswered to the file named by the second argument (the host's environment is sealed, so arguments carry both).
 */
const delayMs = Number(process.argv[2]);
const reportTo = String(process.argv[3]);
const reader = new FrameReader();
let unanswered = 0;
let most = 0;
const send = (message: unknown): void => {
  const frame = encodeFrame(message);
  let written = 0;
  while (written < frame.byteLength) {
    try {
      written += writeSync(3, frame, written);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
      Bun.sleepSync(1);
    }
  }
};
for await (const chunk of Bun.stdin.stream()) {
  for (const { message } of reader.push(chunk)) {
    const request = message as { id: number; kind: string };
    if (request.kind === 'bulk.put.chunk') {
      unanswered += 1;
      most = Math.max(most, unanswered);
      setTimeout(() => {
        unanswered -= 1;
        send({ id: request.id, ok: true, kind: request.kind });
      }, delayMs);
    } else if (request.kind === 'bulk.put.begin') {
      send({ id: request.id, ok: true, kind: request.kind, put: request.id });
    } else if (request.kind === 'bulk.put.end') {
      appendFileSync(reportTo, `${most}\n`);
      send({ id: request.id, ok: true, kind: request.kind, identity: { device: '1', inode: '1' } });
    }
  }
}

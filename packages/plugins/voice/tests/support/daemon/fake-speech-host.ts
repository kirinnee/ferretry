/**
 * A FAKE VOICE HOST for the tests: the same frames (requests on stdin, answers on fd 3) as `daemon/worker/voice-host.ts` (it answers `host.open` and `host.close` and ignores the channel of everything else), with the
 * behaviours a real native library can have, chosen by the text it is asked to speak (or, for a transcribe, by 7 samples) (a sealed child has no environment to
 * carry a script in): (`SEGV` and `ABORT`) kill this process with that signal in the middle of a call (what a fault inside
 * onnxruntime does), `OOMKILL` is killed outright (what the kernel's out-of-memory killer does), `HANG` never answers, `NOISE` prints a native library's kind of noise on stdout AND stderr between frames (whole lines, partial lines with no end, binary junk, more lines than any log should keep) and still answers, `BADFRAME` writes bytes that are not a frame on the frame descriptor and nothing after them (it stays until it is killed), `EXIT` exits with a code, `LATER` holds its answer, `FLUSHEND` writes every held answer and its own and exits 0 at once, `TRUNCATE` writes all but the last byte of its answer and closes the frame descriptor (stdin stays open), `CLOSEPIPE` closes the frame descriptor between answers (stdin stays open), `PRIVATE` prints the text it was asked to speak on stderr, the way a native library puts it in a failure message, `STRAY` sends an answer nobody asked for and a message that is no answer before its real one, `ENDCHANNEL` says its channel's worker ended on its own (`ENDCHANNELNOWORDS`: without saying why), `REFUSE` fails the call without a sentence; a `bulk.hash` is never answered; a probe of an addon whose path says `WRONGKIND` is answered as something else; `HANGCLOSE` answers, and from then on the host never answers a close. Anything
 * else is spoken. Its pid is in every answer so a test can see which child answered.
 */
import { closeSync, writeSync } from 'node:fs';
import { encodeFrame, FrameReader } from '../../../daemon/lib/native/frames.ts';

const reader = new FrameReader();
const held: Uint8Array[] = [];
let closeHangs = false;
const FRAME_FD = 3;
const sendBytes = (bytes: Uint8Array): void => {
  let written = 0;
  while (written < bytes.byteLength) {
    try {
      written += writeSync(FRAME_FD, bytes, written);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
      Bun.sleepSync(1);
    }
  }
};
const say = (message: unknown): void => sendBytes(encodeFrame(message));
/** What a native library prints: lines, a line with no end, bytes that are not text, and a great deal of it. */
function noise(): void {
  writeSync(1, 'ort: warning: some graph was optimised\n');
  writeSync(1, 'a partial line with no newline ');
  writeSync(1, Uint8Array.from([0, 1, 2, 0xff, 0xfe, 0x46, 0x59, 0x53, 0x48, 0xff, 0xff, 0xff, 0xff, 10]));
  writeSync(2, 'libmediapipe: W0000 inference feedback manager disabled\n');
  writeSync(2, Uint8Array.from([0x80, 0x81, 0x00, 0x1b, 0x5b, 0x33, 0x31, 0x6d]));
  for (let line = 0; line < 200; line += 1) writeSync(1, `noise line ${line}\n`);
  writeSync(1, 'x'.repeat(100_000));
}

for await (const chunk of Bun.stdin.stream()) {
  for (const { message } of reader.push(chunk)) {
    const request = message as { id: number; kind: string; ch?: number; text?: string; samples?: Float32Array };
    switch (request.kind) {
      case 'host.open':
      case 'host.close':
      case 'release':
        if (request.kind === 'host.close' && closeHangs) break;
        say({ id: request.id, ok: true, kind: request.kind, pid: process.pid });
        break;
      case 'bulk.hash':
        break; // the bulk lane that never answers
      case 'probe':
        say({
          id: request.id,
          ok: true,
          kind: (request as { addon?: string }).addon?.includes('WRONGKIND') ? 'release' : 'probe',
          version: 'fake-1',
          pid: process.pid,
        });
        break;
      case 'load':
        say({ id: request.id, ok: true, kind: 'load', loadMs: 5, memoryMb: 1, pid: process.pid });
        break;
      case 'transcribe':
        if (request.samples?.length === 7) process.kill(process.pid, 'SIGSEGV');
        say({
          id: request.id,
          ok: true,
          kind: 'transcribe',
          text: `heard ${request.samples?.length ?? 0}`,
          decodeMs: 1,
        });
        break;
      case 'speak': {
        const text = request.text ?? '';
        if (text.includes('SEGV')) process.kill(process.pid, 'SIGSEGV');
        if (text.includes('ABORT')) process.kill(process.pid, 'SIGABRT');
        if (text.includes('OOMKILL')) process.kill(process.pid, 'SIGKILL');
        if (text.includes('EXIT')) process.exit(3);
        if (text.includes('NOISE')) noise();
        if (text.includes('BADFRAME')) {
          sendBytes(new TextEncoder().encode('this is not a frame at all, just a library printing'));
          // Nothing after it: the reader gives up on this host and closes the pipe, and an answer written then would end this process by itself.
          break;
        }
        if (text.includes('HANGCLOSE')) closeHangs = true;
        if (text.includes('HANG') && !text.includes('HANGCLOSE')) break;
        if (text.includes('STRAY')) {
          say({ id: 987_654, ok: true, kind: 'speak' });
          say({ note: 'no id' });
        }
        if (text.includes('ENDCHANNEL')) {
          say({
            kind: 'host.ended',
            ch: request.ch,
            ...(text.includes('NOWORDS') ? {} : { sentence: 'its worker stopped (fake)' }),
          });
          break;
        }
        if (text.includes('REFUSE')) {
          say({ id: request.id, ok: false });
          break;
        }
        if (text.includes('PRIVATE')) writeSync(2, `tokenization failed for: ${text}\n`);
        const answer = encodeFrame({
          id: request.id,
          ok: true,
          kind: 'speak',
          samples: new Float32Array(160).fill(0.25),
          speakMs: 2,
          pid: process.pid,
        });
        if (text.includes('LATER')) {
          held.push(answer);
          break;
        }
        if (text.includes('FLUSHEND')) {
          for (const frame of [...held, answer]) sendBytes(frame);
          process.exit(0);
        }
        if (text.includes('CLOSEPIPE')) {
          closeSync(FRAME_FD);
          break;
        }
        if (text.includes('TRUNCATE')) {
          sendBytes(answer.subarray(0, answer.byteLength - 1));
          closeSync(FRAME_FD);
          break;
        }
        sendBytes(answer);
        break;
      }
      default:
        say({ id: request.id, ok: false, sentence: 'The fake host does not know that.' });
    }
  }
}

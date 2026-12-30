import { describe, expect, test } from 'bun:test';
import { CLASS_UNIT_SIZES, UNIT_SAMPLES, type LinkClass } from '../../../contract/index.ts';
import type { OpusCall, OpusReply } from '../../../daemon/lib/host/opus-protocol.ts';
import type { RequestThread } from '../../../daemon/lib/engine/ports.ts';
import { codecOverThread, type OpusThread } from '../../../daemon/lib/stream/opus.ts';

/** The real opus program in a real worker thread: what the voice host runs for each stream. */
function realThread(): OpusThread & { stop(): void } {
  const worker = new Worker(new URL('../../../daemon/worker/opus.worker.ts', import.meta.url));
  let id = 0;
  const waiting = new Map<number, (reply: OpusReply) => void>();
  worker.onmessage = (event: MessageEvent<OpusReply>) => {
    const reply = event.data;
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  };
  return {
    call: async (request: OpusCall) =>
      await new Promise((resolve, reject) => {
        id += 1;
        waiting.set(id, reply => (reply.ok ? resolve(reply) : reject(new Error(reply.sentence))));
        worker.postMessage({ ...request, id });
      }),
    terminate: async () => void worker.terminate(),
    onEnd: () => undefined,
    stop: () => void worker.terminate(),
  } as OpusThread & { stop(): void };
}

const sine = (index: number): number => Math.round(8_000 * Math.sin(index * 0.09));
const frames = (count: number): Int16Array =>
  Int16Array.from({ length: count * UNIT_SAMPLES }, (_, index) => sine(index));

describe('the opus program of the voice host (M: real worker, real WebAssembly)', () => {
  for (const linkClass of ['clean', 'a'] as const satisfies readonly LinkClass[]) {
    test(`class ${linkClass}: five frames in, five constant-size packets out, and they decode to five frames`, async () => {
      const thread = realThread();
      try {
        const codec = codecOverThread(thread, linkClass);
        const packets = await codec.encode(frames(5));
        expect(packets.map(packet => packet.length)).toEqual(Array(5).fill(CLASS_UNIT_SIZES[linkClass].upOpusBytes));
        // Five packets exactly fill the audio area of one downlink unit.
        expect(packets.reduce((sum, packet) => sum + packet.length, 0)).toBe(CLASS_UNIT_SIZES[linkClass].downOpusBytes);
        const decoded = await codec.decode(packets);
        expect(decoded.length).toBe(5 * UNIT_SAMPLES);
        // Silence and speech are the same size.
        const quiet = await codec.encode(new Int16Array(UNIT_SAMPLES));
        expect(quiet[0]?.length).toBe(CLASS_UNIT_SIZES[linkClass].upOpusBytes);
        codec.close();
      } finally {
        thread.stop();
      }
    });
  }

  test('a part frame is zero padded to a whole one, and a packet that is not Opus is refused with a sentence', async () => {
    const thread = realThread();
    try {
      const codec = codecOverThread(thread, 'clean');
      expect(await codec.encode(new Int16Array(700))).toHaveLength(2);
      // (a try, not `.rejects`: bun 1.4's `.rejects` does not wait for a worker's reply)
      let refusal = '';
      try {
        await codec.decode([new Uint8Array(4_000)]);
      } catch (error) {
        refusal = (error as Error).message;
      }
      expect(refusal).toBe('The sound codec could not decode.');
    } finally {
      thread.stop();
    }
  });

  test('answers the --check probe without opening a codec', async () => {
    const worker = new Worker(new URL('../../../daemon/worker/opus.worker.ts', import.meta.url));
    try {
      const answer = await new Promise<unknown>(resolve => {
        worker.onmessage = event => resolve(event.data);
        worker.postMessage({ probe: true });
      });
      expect(answer).toEqual({ probe: true, ok: true });
    } finally {
      worker.terminate();
    }
  });
});

describe('the thin end on the daemon side', () => {
  test('encode pads to whole frames and cuts the answer into packets; decode joins the packets it sends', async () => {
    const seen: OpusCall[] = [];
    const thread: RequestThread<OpusCall, OpusReply & { ok: true }> = {
      call: async request => {
        seen.push(request);
        if (request.kind === 'opus.encode')
          return { id: 1, ok: true, kind: 'opus.encode', packets: Uint8Array.of(1, 1, 2, 2, 2), lengths: [2, 3] };
        if (request.kind === 'opus.decode')
          return { id: 1, ok: true, kind: 'opus.decode', samples: new Uint8Array(request.lengths.length * 1280) };
        return { id: 1, ok: true, kind: 'opus.open' };
      },
      terminate: async () => undefined,
      onEnd: () => undefined,
    };
    const codec = codecOverThread(thread as OpusThread, 'a');
    expect(await codec.encode(new Int16Array(700))).toEqual([Uint8Array.of(1, 1), Uint8Array.of(2, 2, 2)]);
    const decoded = await codec.decode([Uint8Array.of(9, 9), Uint8Array.of(8)]);
    expect(decoded.length).toBe(2 * UNIT_SAMPLES);
    expect(seen.map(call => call.kind)).toEqual(['opus.open', 'opus.encode', 'opus.decode']);
    const encode = seen[1];
    expect(encode?.kind === 'opus.encode' && encode.samples.byteLength).toBe(2 * UNIT_SAMPLES * 2);
    const decode = seen[2];
    expect(decode?.kind === 'opus.decode' && [...decode.packets, ...decode.lengths]).toEqual([9, 9, 8, 2, 1]);
  });

  test('no channel is opened before it may be: every call waits for that, and a stream that ends meanwhile opens none', async () => {
    const codecThat = (may: Promise<void>) => {
      const seen: string[] = [];
      const thread: RequestThread<OpusCall, OpusReply & { ok: true }> = {
        call: async request => {
          seen.push(request.kind);
          return { id: 1, ok: true, kind: 'opus.decode', samples: new Uint8Array(0) };
        },
        terminate: async () => void seen.push('ended'),
        onEnd: () => undefined,
      };
      const source = (): OpusThread => {
        seen.push('channel');
        return thread as OpusThread;
      };
      return { seen, codec: codecOverThread(source, 'clean', async () => await may) };
    };
    const go = Promise.withResolvers<void>();
    const waits = codecThat(go.promise);
    const decoded = Promise.all([waits.codec.decode([Uint8Array.of(1)]), waits.codec.decode([Uint8Array.of(2)])]);
    await Bun.sleep(5);
    expect(waits.seen).toEqual([]);
    go.resolve();
    await decoded;
    waits.codec.close();
    expect(waits.seen).toEqual(['channel', 'opus.open', 'opus.decode', 'opus.decode', 'ended']);

    const late = Promise.withResolvers<void>();
    const ends = codecThat(late.promise);
    const pending = ends.codec.decode([Uint8Array.of(1)]).then(
      () => 'decoded',
      (error: Error) => error.message,
    );
    ends.codec.close();
    late.resolve();
    expect(await pending).toBe('the stream ended before its sound codec was opened');
    expect(ends.seen).toEqual([]);
  });
});

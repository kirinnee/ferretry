import {
  type ByteLink,
  ChannelReader,
  type DaemonMessage,
  type Picture,
  type WorkerMessage,
  WorkerMessageSchema,
  encodeMessage,
} from '../../contract/index.ts';
import { pipePair } from './pipe-pair.ts';

/** A manual clock and timer set: nothing waits for real time. */
export function clock() {
  countDecodes();
  let now = 1_000_000;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  return {
    now: () => now,
    timer: (delayMs: number, run: () => void) => {
      const entry = { at: now + delayMs, run, live: true };
      timers.push(entry);
      return () => {
        entry.live = false;
      };
    },
    /** Moves time on and runs what came due, in order, letting promises settle in between. */
    async advance(ms: number) {
      const to = now + ms;
      for (;;) {
        await settle();
        const due = timers.filter(entry => entry.live && entry.at <= to).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        now = Math.max(now, due.at);
        due.live = false;
        due.run();
      }
      now = to;
      await settle();
    },
  };
}

/**
 * Picture decodes in flight. The only work of the worker that takes REAL time is a picture decode (`Bun.Image`, off the main thread): every
 * other step is a promise chain that finishes inside one macrotask turn. `clock()` therefore counts the decodes (it wraps `Bun.Image`, which
 * `toJpeg` reads at every call) and `settle()` waits for that count, not for a fixed number of turns.
 *
 * NOT covered: real async work that is NOT a picture decode. The worker has none today; if it ever gets some (a timer, file, child or fetch of its
 * own), it is not waited for here and a test would go on before it has finished: count it in this file too.
 */
let decoding = 0;
let counting = false;
let extraDecodeTurns = 0;
/** For a test: every decode lasts this many macrotask turns longer (0 = none), so that a decode which outlasts any FIXED number of turns is deterministic. */
export const slowDecodes = (turns: number): void => {
  extraDecodeTurns = turns;
};
type ImageLike = {
  jpeg(o: unknown): ImageLike;
  resize(w: number, h: number, o: unknown): ImageLike;
  bytes(): Promise<Uint8Array>;
};
const wrapImage = (image: ImageLike): ImageLike => ({
  jpeg: o => wrapImage(image.jpeg(o)),
  resize: (w, h, o) => wrapImage(image.resize(w, h, o)),
  bytes: async () => {
    decoding += 1;
    try {
      const bytes = await image.bytes();
      for (let turn = 0; turn < extraDecodeTurns; turn += 1) await new Promise<void>(done => setTimeout(done, 0));
      return bytes;
    } finally {
      decoding -= 1;
    }
  },
});
/** Wraps `Bun.Image` once per process so that every decode is counted; the real class does all the work. */
function countDecodes(): void {
  if (counting) return;
  counting = true;
  const holder = Bun as unknown as { Image: new (input: Uint8Array, options: unknown) => ImageLike };
  const Real = holder.Image;
  holder.Image = new Proxy(Real, {
    construct: (target, args) => wrapImage(Reflect.construct(target, args)) as unknown as object,
  });
}

/** More than this many macrotask turns in one settle() means a decode that never ends: the test fails loudly instead of passing. */
const SETTLE_LIMIT_TURNS = 100_000;

/**
 * Lets every promise that can settle without time settle: macrotask turns until NO picture decode is running for two turns in a row (a
 * decode takes real time, more under load; a promise chain takes none, so two turns is all a quiet step costs). It waits for that condition,
 * however long the box takes, and never for a fixed count of turns.
 *
 * NOTE: it waits ONLY for picture decodes. The worker has no other real asynchrony today (no timer, file, child or fetch of its own: the clock, the
 * backend and the pipe are all injected and finish inside one turn). If real async work is ever added to the worker, count it here too, or a
 * test will go on before it has finished.
 */
async function settle(): Promise<void> {
  let calm = 0;
  for (let turn = 0; calm < 2; turn += 1) {
    if (turn >= SETTLE_LIMIT_TURNS) throw new Error('settle(): a picture decode did not end');
    await new Promise<void>(done => setTimeout(done, 0));
    calm = decoding === 0 ? calm + 1 : 0;
  }
}

/** The daemon's end of a phones lane: sends the daemon's messages, reads what the worker sent. */
export function daemonEnd() {
  const [worker, daemon] = pipePair();
  const reader = new ChannelReader<WorkerMessage>(WorkerMessageSchema);
  const messages: WorkerMessage[] = [];
  const pictures: Picture[] = [];
  let failed: string | undefined;
  let closed = false;
  daemon.onData(run => {
    const step = reader.feed(run);
    if (!step.ok) {
      failed = step.sentence;
      return;
    }
    for (const frame of step.frames) {
      if (frame.kind === 'message') messages.push(frame.message);
      else pictures.push(frame.picture);
    }
  });
  daemon.onClose(() => {
    closed = true;
  });
  return {
    worker: worker as ByteLink,
    messages,
    pictures,
    /** The `result` the worker sent for one request. */
    answerOf: (req: number) =>
      messages.find(
        (message): message is Extract<WorkerMessage, { t: 'result' }> => message.t === 'result' && message.req === req,
      ),
    send(message: DaemonMessage): void {
      const frame = encodeMessage(message);
      if (frame === undefined) throw new Error('test message too large');
      daemon.write(frame);
    },
    /** The last message of one kind, or undefined. */
    last<T extends WorkerMessage['t']>(kind: T): Extract<WorkerMessage, { t: T }> | undefined {
      return messages.filter((message): message is Extract<WorkerMessage, { t: T }> => message.t === kind).at(-1);
    },
    get failed() {
      return failed;
    },
    get closed() {
      return closed;
    },
    /** Bytes the daemon wrote that are not a frame of this channel. */
    raw: (bytes: Uint8Array) => daemon.write(bytes),
    close: () => daemon.close(),
  };
}

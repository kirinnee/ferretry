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
      // The last settle() of the loop found nothing due and nothing moving: moving `now` changes nothing that could still be running.
      now = to;
    },
  };
}

/**
 * Picture decodes in flight. The only work of the worker that takes REAL time is a picture decode (`Bun.Image`, off the main thread): every
 * other step is a promise chain that finishes inside one macrotask turn. `clock()` therefore counts the decodes (it wraps `Bun.Image`, which
 * `toJpeg` reads at every call) and `settle()` waits for that count, not for a fixed number of turns.
 */
let decoding = 0;
/** Whoever waits for the decodes in flight to end; woken by the event itself (the last one ending), never by a poll. */
let idleWaiters: (() => void)[] = [];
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
      for (let step = 0; step < extraDecodeTurns; step += 1) await turn();
      return bytes;
    } finally {
      decoding -= 1;
      if (decoding === 0) {
        const waiting = idleWaiters;
        idleWaiters = [];
        for (const wake of waiting) wake();
      }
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

/** One macrotask turn: every promise step that can finish without time has finished when this resolves (microtasks run first). */
const turn = (): Promise<void> => new Promise<void>(done => setImmediate(done));

/** A decode that has not ended after this long is stuck: the test fails loudly (the box's speed never takes this long for one decode). */
const DECODE_STUCK_MS = 4_000;

/**
 * Lets every promise that can settle without time settle: ONE macrotask turn, then, only while a picture decode is running, wait for
 * the decodes to END (the event itself: the last one ending wakes this), then one more turn, until a turn finds none running. A promise
 * chain takes no time, so a quiet step costs exactly one turn; what a step costs on a loaded box is therefore the box's cost of ONE
 * turn, not of a handful (the old two-turn calm and the trailing settle made a 90-step test 360 timer turns, each at least 1 ms and about 9 ms
 * inside a READY run: 3 to 5 s against the 5 s limit). A decode makes it wait however long the box takes.
 *
 * NOTE: it waits ONLY for picture decodes. The worker has no other real asynchrony today (no timer, file, child or fetch of its own: the clock, the
 * backend and the pipe are all injected and finish inside one turn). If real async work is ever added to the worker, count it here too, or a
 * test will go on before it has finished. NOT covered: a decode that STARTS in a later turn without any promise step leading to it (nothing does).
 */
async function settle(): Promise<void> {
  for (;;) {
    await turn();
    if (decoding === 0) return;
    let stuck: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<void>(done => idleWaiters.push(done));
    const timedOut = new Promise<never>((_, fail) => {
      stuck = setTimeout(() => fail(new Error('settle(): a picture decode did not end')), DECODE_STUCK_MS);
    });
    try {
      await Promise.race([ended, timedOut]);
    } finally {
      clearTimeout(stuck);
    }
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

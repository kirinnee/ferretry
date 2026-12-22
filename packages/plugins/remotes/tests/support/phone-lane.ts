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

/** Lets every promise that can settle without time settle: macrotask turns (a picture is decoded off the main thread, which takes real time under load). */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await new Promise<void>(done => setTimeout(done, 2));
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

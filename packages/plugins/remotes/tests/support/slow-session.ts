import { linkPipe } from '../../agent/pipe.ts';
import {
  type CommandHostFrame,
  type CommandWorkerFrame,
  CommandWorkerFrameSchema,
} from '../../contract/command-wire.ts';
import { FrameLink, LaneMux } from '../../contract/index.ts';
import type { commandWorker } from './command-worker.ts';

/** As many records as a session may have on their way, and when the other side gives some back. */
const WINDOW = 32;
const TICK_MS = 50;
/** A record carries its bytes as text. */
const sizeOf = (bytes: Uint8Array): number => Math.ceil((bytes.length * 4) / 3) + 60;

/**
 * The worker's commands over every layer the real link has: the lanes, the pipe, a session with its window of records, and under it a carrier
 * that takes so many bytes a second. What is printed waits in each of them, and only the whole of it says when somebody sees it.
 */
export function slowSession(world: ReturnType<typeof commandWorker>, bytesPerSecond: number) {
  const waiting: Uint8Array[] = [];
  const onTheWay: Uint8Array[] = [];
  let credit = WINDOW;
  let owed = 0;
  let budget = 0;
  const move = (): void => {
    while (credit > 0) {
      const next = waiting.shift();
      if (next === undefined) return;
      credit -= 1;
      onTheWay.push(next);
    }
  };
  const fail = (sentence: string): void => {
    throw new Error(sentence);
  };
  const near = linkPipe({
    send: bytes => {
      waiting.push(bytes.slice());
      move();
    },
    leave: () => undefined,
    queued: () => waiting.reduce((sum, one) => sum + sizeOf(one), 0),
    after: world.after,
  });
  const far = linkPipe({
    send: bytes => near.feed(bytes),
    leave: () => undefined,
    queued: () => 0,
    after: world.after,
  });
  const lanes = new LaneMux(near.pipe, fail);
  const heard: CommandWorkerFrame[] = [];
  const there = new LaneMux(far.pipe, fail);
  const frames = new FrameLink<CommandWorkerFrame, CommandHostFrame>(there.lane('commands'), CommandWorkerFrameSchema);
  frames.onFrame(frame => heard.push(frame));
  world.server.serve(lanes.lane('commands'), near.small);
  const tick = async (): Promise<void> => {
    budget += (bytesPerSecond * TICK_MS) / 1_000;
    for (let next = onTheWay[0]; next !== undefined && budget >= sizeOf(next); next = onTheWay[0]) {
      budget -= sizeOf(next);
      onTheWay.shift();
      far.feed(next);
      owed += 1;
      if (owed < WINDOW / 2) continue;
      credit += owed;
      owed = 0;
      move();
    }
    if (onTheWay.length === 0) budget = 0;
    await world.pass(TICK_MS);
    // What was only a promise away has happened too, also when no timer was due.
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  };
  return {
    heard,
    lanes,
    /** The daemon's end of them. */
    there,
    tell: (frame: CommandHostFrame) => frames.send(frame),
    wait: async (ms: number): Promise<void> => {
      for (let at = 0; at < ms; at += TICK_MS) await tick();
    },
    /** Whether it is so before this much of the made-up time has passed. */
    until: async (so: () => boolean, within: number): Promise<boolean> => {
      for (let at = 0; at < within; at += TICK_MS) {
        if (so()) return true;
        await tick();
      }
      return so();
    },
  };
}

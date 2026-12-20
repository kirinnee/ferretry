import { describe, expect, test } from 'bun:test';
import {
  type ByteLink,
  CHUNK_MAX_CHARS,
  FrameLink,
  type HostFrame,
  HostFrameSchema,
  LANE_CHUNK_BYTES,
  LaneMux,
  type WorkerFrame,
  WorkerFrameSchema,
} from '../../contract/index.ts';
import { StreamByteLink } from '../../daemon/lib/stream-link.ts';

/**
 * ONE FRAME ACROSS THE 32 KiB LANE BOUNDARY, with the real adapters on both sides and nothing driven by hand: a message whose
 * lane frame is 32 KiB + 5 bytes is cut by the link's own chunk size, and its last five bytes (and anything queued behind
 * them) must arrive with NO unrelated traffic to wake the link.
 */
const full = 'x'.repeat(CHUNK_MAX_CHARS);

/** The daemon's end: a stream link whose downstream hands every frame it is given to `toWorker` (unless `busy`). */
function daemonEnd(toWorker: (bytes: Uint8Array) => void) {
  const timers: (() => void)[] = [];
  const state = { busy: false };
  const stream = new StreamByteLink(
    {
      send: frame => {
        const bytes = frame as Uint8Array;
        toWorker(bytes);
        return bytes.length;
      },
      close: () => undefined,
      bufferedBytes: () => (state.busy ? 1_000_000 : 0),
    },
    {
      after: (_delay, run) => {
        timers.push(run);
        return () => undefined;
      },
    },
  );
  const fails: string[] = [];
  const mux = new LaneMux(stream, sentence => fails.push(sentence));
  return { stream, mux, fails, timers, state };
}

/** The worker's end: a link that takes at most one session frame (32 KiB) a write and never says it is writable. */
function workerEnd(toDaemon: (bytes: Uint8Array) => void) {
  const data = new Set<(chunk: Uint8Array) => void>();
  const pipe: ByteLink = {
    write: bytes => {
      const chunk = bytes.subarray(0, LANE_CHUNK_BYTES);
      toDaemon(chunk.slice());
      return chunk.length;
    },
    onData: listener => {
      data.add(listener);
      return () => data.delete(listener);
    },
    onWritable: () => () => undefined,
    onClose: () => () => undefined,
    close: () => undefined,
  };
  const mux = new LaneMux(pipe, () => undefined);
  return {
    mux,
    feed: (bytes: Uint8Array) => {
      for (const listener of data) listener(bytes);
    },
  };
}

describe('a frame that crosses the 32 KiB lane boundary', () => {
  test('daemon to worker: a lone frame arrives whole, with no timer and no other traffic', () => {
    let worker: ReturnType<typeof workerEnd> | undefined;
    const daemon = daemonEnd(bytes => worker?.feed(bytes));
    worker = workerEnd(() => undefined);
    const heard: HostFrame[] = [];
    new FrameLink<HostFrame, WorkerFrame>(worker.mux.lane('processes'), HostFrameSchema).onFrame(frame =>
      heard.push(frame),
    );
    const sender = new FrameLink<WorkerFrame, HostFrame>(daemon.mux.lane('processes'), WorkerFrameSchema);
    const data: HostFrame = { t: 'data', ch: 1, text: full };
    expect(sender.send(data)).toBe(true);
    expect(heard).toEqual([data]);
    expect(daemon.timers).toHaveLength(0);
    expect(daemon.fails).toEqual([]);
  });

  test('daemon to worker: a close queued behind it while the session is backed up drains in order once it has room', () => {
    let worker: ReturnType<typeof workerEnd> | undefined;
    const daemon = daemonEnd(bytes => worker?.feed(bytes));
    worker = workerEnd(() => undefined);
    const heard: HostFrame[] = [];
    new FrameLink<HostFrame, WorkerFrame>(worker.mux.lane('processes'), HostFrameSchema).onFrame(frame =>
      heard.push(frame),
    );
    const sender = new FrameLink<WorkerFrame, HostFrame>(daemon.mux.lane('processes'), WorkerFrameSchema);
    const data: HostFrame = { t: 'data', ch: 1, text: full };
    const close: HostFrame = { t: 'close', ch: 1 };
    daemon.state.busy = true;
    sender.send(data);
    sender.send(close);
    expect(heard).toEqual([]);
    daemon.state.busy = false;
    // Every retry the link asked for, one after another: the 5 bytes past the boundary and the close both go with no help.
    for (let turn = 0; turn < 5 && daemon.timers.length > 0; turn += 1) daemon.timers.shift()?.();
    expect(heard).toEqual([data, close]);
  });

  test('worker to daemon: a lone frame arrives whole though the worker link never says it is writable', () => {
    let daemon: ReturnType<typeof daemonEnd> | undefined;
    const worker = workerEnd(bytes => daemon?.stream.receive(bytes));
    daemon = daemonEnd(() => undefined);
    const heard: WorkerFrame[] = [];
    new FrameLink<WorkerFrame, HostFrame>(daemon.mux.lane('processes'), WorkerFrameSchema).onFrame(frame =>
      heard.push(frame),
    );
    const sender = new FrameLink<HostFrame, WorkerFrame>(worker.mux.lane('processes'), HostFrameSchema);
    const answer: WorkerFrame = { t: 'data', ch: 1, text: full };
    expect(sender.send(answer)).toBe(true);
    expect(heard).toEqual([answer]);
    expect(daemon.fails).toEqual([]);
  });
});

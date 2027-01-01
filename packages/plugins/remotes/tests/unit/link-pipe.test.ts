import { describe, expect, test } from 'bun:test';
import { HIGH_WATER_BYTES, linkPipe, RETRY_MS, SMALL_CHUNK_BYTES, SMALL_WATER_BYTES } from '../../agent/pipe.ts';
import {
  CHUNK_MAX_CHARS,
  FrameLink,
  type HostFrame,
  HostFrameSchema,
  LaneMux,
  OUTBOX_MAX_BYTES,
  type WorkerFrame,
  WorkerFrameSchema,
} from '../../contract/index.ts';
import { StreamByteLink } from '../../daemon/lib/stream-link.ts';

/**
 * THE WORKER'S END OF THE LINK with the real adapters and a session scripted only where the carrier is: `paused` is a carrier that
 * has returned no credit (everything sent waits in the session's own queue), and `release` is credit coming back.
 */
function worker() {
  const waiting: Uint8Array[] = [];
  const delivered: Uint8Array[] = [];
  const timers: { run: () => void; live: boolean }[] = [];
  const state = { paused: false, left: 0, queuedHighest: 0 };
  const queued = (): number => waiting.reduce((total, piece) => total + piece.length, 0);
  const pipe = linkPipe({
    send: bytes => {
      (state.paused ? waiting : delivered).push(bytes.slice());
      state.queuedHighest = Math.max(state.queuedHighest, queued());
    },
    leave: () => {
      state.left += 1;
    },
    queued,
    after: (_delay, run) => {
      const timer = { run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
  const lanes = new LaneMux(pipe.pipe, () => undefined);
  return {
    pipe,
    lanes,
    waiting,
    delivered,
    state,
    queued,
    /** Credit returns: what waited is sent, then the pipe's refused writers are told. */
    release: () => {
      state.paused = false;
      delivered.push(...waiting.splice(0));
      for (const timer of timers.splice(0)) if (timer.live) timer.run();
    },
  };
}

describe('the worker link as a pipe, with a carrier that stops returning credit', () => {
  test('made small, it takes little at a time and lets little wait; then as before again', () => {
    const link = worker();
    const fill = (): number => {
      let all = 0;
      for (let taken = -1; taken !== 0; all += taken) taken = link.pipe.pipe.write(new Uint8Array(64 * 1024));
      return all + 1;
    };
    link.state.paused = true;
    link.pipe.small(true);
    expect(fill()).toBeLessThan(SMALL_WATER_BYTES + SMALL_CHUNK_BYTES);
    expect(link.waiting.every(piece => piece.length <= SMALL_CHUNK_BYTES)).toBe(true);
    link.pipe.small(false);
    fill();
    expect(link.queued()).toBeGreaterThanOrEqual(HIGH_WATER_BYTES);
  });

  test('takes bytes up to the session queue bound, refuses past it, and says when to try again', () => {
    const w = worker();
    let told = 0;
    w.pipe.pipe.onWritable(() => {
      told += 1;
    });
    w.state.paused = true;
    const piece = new Uint8Array(32 * 1024);
    let taken = 0;
    for (let turn = 0; turn < 20 && w.pipe.pipe.write(piece) > 0; turn += 1) taken += piece.length;
    expect(taken).toBe(HIGH_WATER_BYTES);
    expect(w.queued()).toBe(HIGH_WATER_BYTES);
    expect(w.pipe.pipe.write(piece)).toBe(0);
    expect(told).toBe(0);
    w.release();
    expect(told).toBe(1);
    expect(RETRY_MS).toBeGreaterThan(0);
    expect(w.pipe.pipe.write(piece)).toBe(piece.length);
  });

  test('a writer that outpaces the carrier ends the link at its own outbox bound; the shared queue never passes its bound', () => {
    const w = worker();
    w.state.paused = true;
    const lane = w.lanes.lane('processes');
    let laneClosed = 0;
    lane.onClose(() => {
      laneClosed += 1;
    });
    const frames = new FrameLink<HostFrame, WorkerFrame>(lane, HostFrameSchema);
    const ends: string[] = [];
    frames.onEnd(why => ends.push(why));
    const text = 'x'.repeat(CHUNK_MAX_CHARS);
    let sent = 0;
    while (frames.send({ t: 'data', ch: 1, text } as never) as boolean) sent += 1;
    expect(ends).toEqual(['The other side stopped reading, so the link was ended.']);
    // What the outbox held is bounded; what already left it is the session's queue, bounded by the pipe.
    expect(sent * text.length).toBeLessThanOrEqual(OUTBOX_MAX_BYTES + HIGH_WATER_BYTES + 64 * 1024);
    // A lane frame is 5 bytes over its stream chunk, so the queue stopped within one frame of the bound.
    expect(w.state.queuedHighest).toBeLessThanOrEqual(HIGH_WATER_BYTES + 32 * 1024 + 5);
    // The lane closed with the framing: that is the fault signal `dial.ts` turns into the end of the session.
    expect(laneClosed).toBe(1);
  });

  test('credit coming back drains everything accepted, in order, whole', () => {
    const w = worker();
    const daemon: Uint8Array[] = [];
    const stream = new StreamByteLink(
      { send: () => 0, close: () => undefined, bufferedBytes: () => 0 },
      { after: () => () => undefined },
    );
    const daemonLanes = new LaneMux(stream, () => undefined);
    const heard: WorkerFrame[] = [];
    new FrameLink<WorkerFrame, HostFrame>(daemonLanes.lane('processes'), WorkerFrameSchema).onFrame(frame =>
      heard.push(frame),
    );
    const frames = new FrameLink<HostFrame, WorkerFrame>(w.lanes.lane('processes'), HostFrameSchema);
    w.state.paused = true;
    const sent: WorkerFrame[] = [];
    for (let turn = 0; turn < 6; turn += 1) {
      const frame: WorkerFrame = { t: 'data', ch: 1, text: String(turn).repeat(CHUNK_MAX_CHARS) };
      sent.push(frame);
      expect(frames.send(frame)).toBe(true);
    }
    sent.push({ t: 'ended', ch: 1, code: 0 });
    frames.send({ t: 'ended', ch: 1, code: 0 });
    expect(w.queued()).toBeLessThanOrEqual(HIGH_WATER_BYTES + 32 * 1024 + 5);
    // Credit returns in rounds: each round sends what waited and tells the writers, until nothing is left anywhere.
    for (let round = 0; round < 40 && heard.length < sent.length; round += 1) {
      w.release();
      for (const piece of w.delivered.splice(0)) {
        daemon.push(piece);
        stream.receive(piece);
      }
    }
    expect(heard).toEqual(sent);
  });

  test('one frame across the 32 KiB boundary arrives whole through the real pipe, with the carrier never saying a thing', () => {
    const w = worker();
    const stream = new StreamByteLink(
      { send: () => 0, close: () => undefined, bufferedBytes: () => 0 },
      { after: () => () => undefined },
    );
    const heard: WorkerFrame[] = [];
    new FrameLink<WorkerFrame, HostFrame>(
      new LaneMux(stream, () => undefined).lane('processes'),
      WorkerFrameSchema,
    ).onFrame(frame => heard.push(frame));
    const frame: WorkerFrame = { t: 'data', ch: 1, text: 'y'.repeat(CHUNK_MAX_CHARS) };
    new FrameLink<HostFrame, WorkerFrame>(w.lanes.lane('processes'), HostFrameSchema).send(frame);
    for (const piece of w.delivered) stream.receive(piece);
    expect(heard).toEqual([frame]);
  });

  test('a link that is over takes nothing and has nothing left to retry', () => {
    const w = worker();
    w.state.paused = true;
    const piece = new Uint8Array(32 * 1024);
    while (w.pipe.pipe.write(piece) > 0);
    w.pipe.end();
    w.release();
    expect(w.pipe.pipe.write(piece)).toBe(0);
    expect(w.pipe.pipe.write(new Uint8Array(0))).toBe(0);
  });
});

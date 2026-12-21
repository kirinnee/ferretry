import { describe, expect, test } from 'bun:test';
import type { z } from 'zod';
import {
  type ByteLink,
  FRAME_MAX_BYTES,
  FrameLink,
  HostFrameSchema,
  OUTBOX_MAX_BYTES,
  WorkerFrameSchema,
  type HostFrame,
  type WorkerFrame,
} from '../../contract/index.ts';
import { pipePair } from '../support/pipe-pair.ts';

const open = (ch: number): HostFrame => ({ t: 'open', ch, kind: 'browser', launch: '{}' });

describe('frames over a byte pipe', () => {
  test('a frame sent by one end is read, whole, by the other, in order', () => {
    const [a, b] = pipePair();
    const sender = new FrameLink<WorkerFrame, HostFrame>(a, WorkerFrameSchema);
    const reader = new FrameLink<HostFrame, WorkerFrame>(b, HostFrameSchema);
    const heard: HostFrame[] = [];
    reader.onFrame(frame => heard.push(frame));
    expect(sender.send(open(1))).toBe(true);
    expect(sender.send({ t: 'data', ch: 1, text: 'héllo 🦦\n' })).toBe(true);
    expect(heard).toEqual([open(1), { t: 'data', ch: 1, text: 'héllo 🦦\n' }]);
  });

  test('a pipe that takes a byte at a time still delivers every frame, and waits for the pipe to be writable', async () => {
    const [a, b] = pipePair({ takes: 1 });
    const sender = new FrameLink<WorkerFrame, HostFrame>(a, WorkerFrameSchema);
    const reader = new FrameLink<HostFrame, WorkerFrame>(b, HostFrameSchema);
    const heard: HostFrame[] = [];
    reader.onFrame(frame => heard.push(frame));
    sender.send(open(2));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(heard).toEqual([open(2)]);
  });

  test('a pipe that took only part of a frame is asked for the rest at once, though it never says it is writable', () => {
    const [a, b] = pipePair();
    const taken: number[] = [];
    const slow: ByteLink = {
      ...a,
      write: bytes => {
        const part = Math.min(3, bytes.length);
        taken.push(part);
        return a.write(bytes.subarray(0, part));
      },
      onWritable: () => () => undefined,
    };
    const sender = new FrameLink<WorkerFrame, HostFrame>(slow, WorkerFrameSchema);
    const reader = new FrameLink<HostFrame, WorkerFrame>(b, HostFrameSchema);
    const heard: HostFrame[] = [];
    reader.onFrame(frame => heard.push(frame));
    sender.send(open(3));
    expect(heard).toEqual([open(3)]);
    expect(taken.length).toBeGreaterThan(2);
  });

  test('a frame that is not JSON of the expected shape ends the link with a sentence, and the other end hears the end', () => {
    const [a, b] = pipePair();
    const reader = new FrameLink<HostFrame, WorkerFrame>(b, HostFrameSchema);
    const ends: string[] = [];
    reader.onEnd(why => ends.push(why));
    // A worker frame is not a host frame: right JSON, wrong direction.
    new FrameLink<WorkerFrame, z.infer<typeof WorkerFrameSchema>>(a, WorkerFrameSchema).send({ t: 'opened', ch: 1 });
    expect(ends).toEqual(['The other side sent a message the link could not read.']);
  });

  test('a declared length over the cap is refused before any of the frame is read, and zero is refused too', () => {
    const [a, b] = pipePair();
    const reader = new FrameLink<HostFrame, WorkerFrame>(b, HostFrameSchema);
    const ends: string[] = [];
    reader.onEnd(why => ends.push(why));
    const big = new Uint8Array(4);
    new DataView(big.buffer).setUint32(0, FRAME_MAX_BYTES + 1);
    a.write(big);
    expect(ends).toEqual(['The other side sent a message larger than the link allows.']);

    const [c, d] = pipePair();
    const second = new FrameLink<HostFrame, WorkerFrame>(d, HostFrameSchema);
    second.onEnd(why => ends.push(why));
    c.write(new Uint8Array(4));
    expect(ends[1]).toBe('The other side sent an empty message.');
  });

  test('a frame this side would send over the cap ends the link instead of being sent', () => {
    const [a] = pipePair();
    const sender = new FrameLink<WorkerFrame, { t: string; text: string }>(a, WorkerFrameSchema);
    const ends: string[] = [];
    sender.onEnd(why => ends.push(why));
    expect(sender.send({ t: 'data', text: 'x'.repeat(FRAME_MAX_BYTES) })).toBe(false);
    expect(ends).toEqual(['This side tried to send a message larger than the link allows.']);
    expect(sender.send({ t: 'data', text: 'late' })).toBe(false);
  });

  test('a reader that stopped reading ends the link at the outbox bound, never growing without limit', () => {
    const [a] = pipePair({ takes: 0 });
    const sender = new FrameLink<WorkerFrame, HostFrame>(a, WorkerFrameSchema);
    const ends: string[] = [];
    sender.onEnd(why => ends.push(why));
    const chunk = 'x'.repeat(32 * 1024);
    let sent = 0;
    while (sender.send({ t: 'data', ch: 1, text: chunk })) sent += 1;
    expect(sent * chunk.length).toBeLessThanOrEqual(OUTBOX_MAX_BYTES);
    expect(ends).toEqual(['The other side stopped reading, so the link was ended.']);
  });

  test('closing says so once, and the pipe ending tells both ends', () => {
    const [a, b] = pipePair();
    const one = new FrameLink<WorkerFrame, HostFrame>(a, WorkerFrameSchema);
    const other = new FrameLink<HostFrame, WorkerFrame>(b, HostFrameSchema);
    const ends: string[] = [];
    one.onEnd(why => ends.push(`one: ${why}`));
    other.onEnd(why => ends.push(`other: ${why}`));
    one.close();
    one.close();
    expect(ends.sort()).toEqual(['one: The link was closed.', 'other: The link ended.']);
  });
});

test('a sensitive frame keeps its final permit until the transport actually takes the bytes', () => {
  // Arrange: the byte link accepts bytes but exposes the permit it must use at final delivery.
  let valid = true;
  const permits: (() => boolean)[] = [];
  const [pipe] = pipePair();
  const subject = new FrameLink<WorkerFrame, HostFrame>(
    {
      ...pipe,
      write: (bytes, permit) => {
        if (permit !== undefined) permits.push(permit);
        return bytes.length;
      },
    },
    WorkerFrameSchema,
  );
  // Act + assert
  expect(subject.sendNow(open(1), () => valid)).toBe(true);
  expect(permits[0]?.()).toBe(true);
  valid = false;
  expect(permits[0]?.()).toBe(false);
  valid = true;
  subject.close();
  expect(permits[0]?.()).toBe(false);
});

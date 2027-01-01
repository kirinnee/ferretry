import { describe, expect, test } from 'bun:test';
import { ENDED_KEEPS_MS, type Piece, READ_WAIT_MAX_MS, UNREAD_ENDS_MS } from '../../contract/index.ts';
import { READ_MAX_BYTES } from '../../daemon/lib/output.ts';
import { SECRET, settle, WILLOW, world } from '../support/world.ts';

async function running(over: object = {}) {
  const given = world();
  await given.access.start();
  await given.allow();
  const { id } = await given.run(WILLOW, over);
  const run = given.access.runOf(WILLOW, id);
  const sent = given.sent[0];
  if (run === undefined || sent === undefined) throw new Error('nothing runs');
  return {
    ...given,
    run,
    sent,
    say: (fd: 1 | 2, text: string | Uint8Array) => sent.say(fd, typeof text === 'string' ? Buffer.from(text) : text),
  };
}
const textOf = (pieces: readonly Piece[], fd = 1) =>
  pieces.flatMap(piece => (piece.fd === fd && 'text' in piece ? [piece.text] : [])).join('');

describe('reading a run', () => {
  test('waits for something new, goes on where it was, and ends with the end', async () => {
    const { run, sent, say } = await running();
    const first = run.read(0, 0, 20_000);
    say(1, 'one\n');
    const one = await first;
    expect([textOf(one.pieces), one.out, one.end]).toEqual(['one\n', 4, undefined]);
    say(2, 'oh\n');
    sent.end({ kind: 'ended', code: 0, dropped: 0 });
    await settle();
    const two = await run.read(one.out, one.err, 20_000);
    expect(textOf(two.pieces, 2)).toBe('oh\n');
    expect(two.end).toEqual({ kind: 'ended', code: 0, dropped: 0 });
  });

  test('with nothing new it comes back empty after its wait', async () => {
    const { run, pass } = await running();
    const read = run.read(0, 0, 5_000);
    await pass(5_000);
    expect(await read).toMatchObject({ pieces: [], out: 0, err: 0 });
  });

  test('a stored secret the computer prints is hidden, also when it comes in two halves', async () => {
    const { run, sent, say, pass } = await running();
    say(1, `a ${SECRET.slice(0, 9)}`);
    const first = await run.read(0, 0, 0);
    expect(textOf(first.pieces)).toBe('a ');
    say(1, `${SECRET.slice(9)} b`);
    const second = await run.read(first.out, 0, 0);
    expect(textOf(second.pieces)).toBe('[secret] b');
    sent.end({ kind: 'ended', code: 0, dropped: 0 });
    await pass(0);
  });

  test('a sign cut in the middle waits for its rest; bytes that are no text come as they are', async () => {
    const { run, say } = await running();
    const euro = Buffer.from('€');
    say(1, Buffer.concat([Buffer.from('a'), euro.subarray(0, 2)]));
    const first = await run.read(0, 0, 0);
    expect(textOf(first.pieces)).toBe('a');
    say(1, euro.subarray(2));
    const second = await run.read(first.out, 0, 0);
    expect(textOf(second.pieces)).toBe('€');
    say(1, Uint8Array.from([0xff, 0xfe, 0x00]));
    const third = await run.read(second.out, 0, 0);
    expect(third.pieces).toEqual([{ fd: 1, b64: Buffer.from([0xff, 0xfe, 0x00]).toString('base64') }]);
  });

  test('a whole sign at the end is shown at once, the longest one too: nothing waits for a next one', async () => {
    const { run, say } = await running();
    say(1, 'done 😀');
    const first = await run.read(0, 0, 0);
    expect([textOf(first.pieces), first.out]).toEqual(['done 😀', Buffer.byteLength('done 😀')]);
    expect(first.end).toBeUndefined();
  });

  test('bytes that are no text and hold a stored secret are not shown, and the command is stopped', async () => {
    const { run, sent, say } = await running();
    say(1, Buffer.concat([Buffer.from([0xff]), Buffer.from(SECRET)]));
    expect((await run.read(0, 0, 0)).pieces).toEqual([]);
    expect(sent.stopped).toBe(1);
    await settle();
    expect(run.end).toMatchObject({ because: expect.stringContaining('stored secret') });
  });

  test('much output comes in parts and none is lost', async () => {
    const { run, sent, say } = await running();
    const text = 'line of output\n'.repeat(20_000);
    say(1, text);
    sent.end({ kind: 'ended', code: 0, dropped: 0 });
    await settle();
    let [out, whole, end] = [0, '', undefined as unknown];
    while (end === undefined) {
      const part = await run.read(out, 0, 0);
      expect(part.out - out).toBeLessThanOrEqual(READ_MAX_BYTES);
      [out, whole, end] = [part.out, whole + textOf(part.pieces), part.end];
    }
    expect(whole).toBe(text);
  });
});

describe('a run nobody reads', () => {
  test('a stop that came while the command was being written down is not lost', async () => {
    const given = world();
    await given.access.start();
    await given.allow();
    const id = 'run0000000000009';
    const going = given.access.run(WILLOW, { id, worker: 'office-box', argv: ['make'], keep: true });
    given.access.runOf(WILLOW, id)?.stop('The ferret stopped it.');
    await going;
    expect(given.sent.map(({ stopped }) => stopped)).toEqual([1]);
  });

  test('is stopped after 30 seconds and says why', async () => {
    const { run, sent, pass } = await running();
    await pass(UNREAD_ENDS_MS - 1);
    expect(sent.stopped).toBe(0);
    const read = run.read(0, 0, 0);
    await pass(0);
    await read;
    await pass(UNREAD_ENDS_MS - 1);
    expect(sent.stopped).toBe(0);
    await pass(1);
    expect(sent.stopped).toBe(1);
    await settle();
    expect(run.end).toMatchObject({ kind: 'ended', because: expect.stringContaining('--keep') });
  });

  test('a read that waits is no sign of life by itself: whoever sent it may be gone', async () => {
    const { run, sent, pass } = await running();
    const waiting = run.read(0, 0, READ_WAIT_MAX_MS);
    await pass(READ_WAIT_MAX_MS);
    await waiting;
    await pass(UNREAD_ENDS_MS - READ_WAIT_MAX_MS - 1);
    expect(sent.stopped).toBe(0);
    await pass(1);
    expect(sent.stopped).toBe(1);
  });

  test('lives on with --keep, and while somebody reads', async () => {
    const kept = await running({ keep: true });
    await kept.pass(10 * UNREAD_ENDS_MS);
    expect(kept.sent.stopped).toBe(0);
    const read = await running();
    for (let round = 0; round < 20; round += 1) {
      const waiting = read.run.read(0, 0, READ_WAIT_MAX_MS);
      await read.pass(READ_WAIT_MAX_MS);
      await waiting;
    }
    expect(read.sent.stopped).toBe(0);
  });

  test('what it printed is kept ten minutes after its end', async () => {
    const { access, run, sent, pass } = await running();
    sent.end({ kind: 'ended', code: 0, dropped: 0 });
    await settle();
    await pass(ENDED_KEEPS_MS - 1);
    expect(access.runOf(WILLOW, run.id)).toBeDefined();
    await pass(1);
    expect(access.runOf(WILLOW, run.id)).toBeUndefined();
  });
});

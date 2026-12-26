import { describe, expect, test } from 'bun:test';
import { TICK_MS } from '../../../contract/index.ts';
import { CHAT, call, fakeFeed, record, rig, said, settle, turn, user } from '../../support/daemon/tail-rig.ts';

/**
 * V-3: the machine speaks the ferret's lines from its Tail records. Built against the `TailFeed` TYPE and a fake feed (live data
 * arrives with core's Wave C): every test drives records through the fake and watches what the stream says down.
 */

describe('the machine speaks the ferret lines from its tail', () => {
  test('a chat stream that asked for the machine voice follows its ferret from the END, once', async () => {
    const r = await rig();
    expect(r.feed.subscribed).toHaveLength(1);
    expect(r.feed.subscribed[0]?.ferretId).toBe('id-of-desk');
    expect(r.feed.subscribed[0]?.from).toBe('end');
    // Tool-result bodies are not asked for.
    expect(r.feed.subscribed[0]?.options?.toolResultBodies).toBeUndefined();
    expect(r.feed.open).toBe(1);
  });

  test('a line the ferret finishes is spoken; the first sound comes within 0.8 s of clock time on a clean link (fake voice and codec)', async () => {
    const r = await rig();
    const before = r.units().length;
    r.feed.push(user(), said('<voice>On it.</voice>'));
    await settle();
    expect(r.spoken).toEqual(['On it.']);
    // Clock time from the record to the first downlink unit that carries sound: one 200 ms tick away at most.
    let waited = 0;
    while (
      r
        .units()
        .slice(before)
        .every(unit => unit.samples === 0) &&
      waited < 2_000
    ) {
      await r.run(TICK_MS);
      waited += TICK_MS;
    }
    expect(waited).toBeLessThanOrEqual(800);
    expect(r.audibleIds()).toEqual([0]);
  });

  test('lines come out in order, one id each; a record grown again adds only its new line', async () => {
    const r = await rig();
    r.feed.push(user(), said('<voice>One.</voice>'));
    await r.run(400);
    r.feed.push(said('<voice>One.</voice> <voice>Two.</voice>'), said('<voice>One.</voice> <voice>Two.</voice>'));
    await r.run(1_200);
    expect(r.spoken).toEqual(['One.', 'Two.']);
    expect(r.audibleIds()).toEqual([0, 1]);
  });

  test('a restart in the middle of a reply speaks no line twice: the new stream starts at the end and reads that turn in silence', async () => {
    const feed = fakeFeed();
    const first = await rig({ feed });
    feed.push(user(), said('<voice>One.</voice>'));
    await first.run(600);
    expect(first.spoken).toEqual(['One.']);
    // The daemon restarts: the stream is gone, its following with it.
    first.stream.close();
    await settle();
    expect(feed.open).toBe(0);
    const second = await rig({ feed });
    expect(feed.subscribed.at(-1)?.from).toBe('end');
    // The same record, grown: its first line was said before this stream existed, so it is text now, not sound.
    feed.push(said('<voice>One.</voice> <voice>Two.</voice>'));
    await second.run(1_000);
    expect(second.spoken).toEqual([]);
    expect(second.audibleIds()).toEqual([]);
    // The next turn that begins in front of the new stream is spoken.
    feed.push(user('u2'), said('<voice>Fresh.</voice>', 'a2'));
    await second.run(600);
    expect(second.spoken).toEqual(['Fresh.']);
  });

  test('an untagged reply is shown as text at the end of the turn: the daemon reads only closed <voice> lines (no second markdown rule)', async () => {
    const r = await rig();
    r.feed.push(user(), said('Everything **passed**, see `run.sh`.\n\n```sh\nls\n```\n\nNothing else.'), turn('end'));
    await r.run(1_000);
    expect(r.spoken).toEqual([]);
  });

  test('the person cuts the reply off: nothing more of that turn is said, not a later line and not the end of the turn, and the next turn is spoken', async () => {
    const r = await rig();
    r.feed.push(user(), said('<voice>One.</voice>'));
    await r.run(400);
    r.hush({ id: 0, samples: 800 });
    await r.run(200);
    // The ferret goes on writing the interrupted turn: a later line, then the turn's end with a line nobody said.
    r.feed.push(
      said('<voice>One.</voice> <voice>Two.</voice>'),
      said('<voice>One.</voice> <voice>Two.</voice> <voice>Three.</voice>'),
      turn('end'),
    );
    await r.run(1_500);
    expect(r.spoken).toEqual(['One.']);
    // The next turn starts clean.
    r.feed.push(user('u2'), said('<voice>Fresh.</voice>', 'a9'));
    await r.run(1_000);
    expect(r.spoken).toEqual(['One.', 'Fresh.']);
  });

  test('the tagged lines not said live are read at the end of the turn', async () => {
    const r = await rig();
    r.feed.push(user(), said('<voice>One.</voice>'));
    await r.run(400);
    // A line that was open while the turn ran and is closed only in the final record is still said once, at the end.
    r.feed.push(said('<voice>One.</voice> <voice>Two.</voice>'), turn('end'));
    await r.run(1_000);
    expect(r.spoken).toEqual(['One.', 'Two.']);
  });

  test('a tagged line the voice refused live (its queue was full) is read at the end of the turn, once', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (open = resolve));
    const r = await rig({ gate });
    // 70 lines while the first is still being made: the voice's queue (64) refuses the last ones, so they are never said live.
    r.feed.push(user(), said(Array.from({ length: 70 }, (_, index) => `<voice>${index}</voice>`).join(' ')));
    await r.run(400);
    open();
    // Short lines and waits: every step here costs real time, and a unit test has 5 s of it.
    await r.run(22_000);
    const live = r.spoken.length;
    expect(live).toBeLessThan(70);
    // The turn ends with the queue drained: the end-of-turn reading says exactly the refused lines, and nothing twice.
    r.feed.push(turn('end'));
    await r.run(9_000);
    expect(r.spoken).toHaveLength(70);
    expect(new Set(r.spoken).size).toBe(70);
  });

  test('a tagged reply that was all said live is not read again at the end', async () => {
    const r = await rig();
    r.feed.push(user(), said('<voice>All done.</voice>'));
    await r.run(400);
    r.feed.push(turn('end'));
    await r.run(600);
    expect(r.spoken).toEqual(['All done.']);
  });

  test('a newer message takes back every line of the older ones that is not heard yet, before it is made (owner 2026-12-24: only the newest message speaks)', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (open = resolve));
    const r = await rig({ gate });
    r.feed.push(user(), said('<voice>First.</voice>'), said('<voice>Narration.</voice>', 'a2'), call());
    await r.run(200);
    r.feed.push(said('<voice>Result.</voice>', 'a3'));
    await r.run(200);
    open();
    await r.run(2_000);
    // The first line was being made and the narration waited behind it; the result is a newer message, so neither was ever heard
    // (the first was handed to the voice, but its sound is thrown away when it is made).
    expect(r.spoken).toEqual(['First.', 'Result.']);
    expect(r.audibleIds()).toEqual([2]);
  });

  test('the person’s next message takes back what the machine still holds of the turn before it, and its own line is said; several blocks of one message stay together', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (open = resolve));
    const r = await rig({ gate });
    r.feed.push(user(), said('<voice>One.</voice> <voice>Two.</voice>'));
    await r.run(200);
    r.feed.push(user('u2'), said('<voice>Fresh.</voice>', 'a2'));
    await r.run(200);
    open();
    await r.run(2_000);
    // `One.` was already being made, so the voice was handed it; no sound of it, nor of `Two.`, ever goes down.
    expect(r.spoken).toEqual(['One.', 'Fresh.']);
    expect(r.audibleIds()).toEqual([2]);
  });

  test('both blocks of ONE message are said, in order (nothing is taken back inside a message)', async () => {
    const r = await rig();
    r.feed.push(user(), said('<voice>One.</voice> <voice>Two.</voice>'));
    await r.run(1_500);
    expect(r.spoken).toEqual(['One.', 'Two.']);
  });

  test('a tool call after a message with three blocks takes back the middle one nobody hears yet; the first and the last are said', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (open = resolve));
    const r = await rig({ gate });
    r.feed.push(user(), said('<voice>One.</voice> <voice>Two.</voice> <voice>Three.</voice>'));
    await r.run(200);
    r.feed.push(call());
    await r.run(200);
    open();
    await r.run(2_000);
    expect(r.spoken).toEqual(['One.', 'Three.']);
    expect(r.audibleIds()).toEqual([0, 2]);
  });

  test('a line already being heard is never taken back, even when it is known to be progress', async () => {
    const r = await rig();
    r.feed.push(user(), said('<voice>First.</voice>'), said('<voice>Narration here.</voice>', 'a2'));
    await r.run(1_000);
    expect(r.audibleIds()).toContain(1);
    r.feed.push(call(), said('<voice>Result.</voice>', 'a3'));
    await r.run(3_000);
    expect(r.spoken).toEqual(['First.', 'Narration here.', 'Result.']);
  });

  test('a line fully heard is never taken back: line, tool call, result line keeps the narration in the cut note', async () => {
    const r = await rig();
    const out = (
      r.stream as unknown as {
        replyOut: {
          said: { skip(id: number): void; cut(cut: unknown): boolean; note(): { text: string } | undefined };
        };
      }
    ).replyOut;
    const skipped: number[] = [];
    const skip = out.said.skip.bind(out.said);
    out.said.skip = (id: number): void => {
      skipped.push(id);
      skip(id);
    };
    r.feed.push(user(), said('<voice>First words here.</voice>'));
    await r.run(3_000);
    r.feed.push(said('<voice>Narration words heard.</voice>', 'a2'));
    await r.run(5_000);
    expect(r.audibleIds()).toEqual([0, 1]);
    // The narration finished playing, then the ferret used a tool, then the result line arrived.
    r.feed.push(call());
    await r.run(1_000);
    r.feed.push(said('<voice>Result words.</voice>', 'a3'));
    await r.run(400);
    expect(skipped).toEqual([]);
    out.said.cut({ id: 2, samples: 1 });
    expect(out.said.note()?.text).toContain('Narration words heard.');
  });

  test('the begun lines are bounded: past 64, the oldest is forgotten and the newest are kept', async () => {
    const r = await rig();
    const out = (
      r.stream as unknown as {
        replyOut: { markBegan(id: number): void; hasStarted(id: number): boolean };
      }
    ).replyOut;
    for (let id = 0; id <= 64; id += 1) out.markBegan(id);
    expect(out.hasStarted(0)).toBe(false);
    expect(out.hasStarted(1)).toBe(true);
    expect(out.hasStarted(64)).toBe(true);
    // A line marked again moves to the newest end, so it outlives one marked once before it.
    out.markBegan(1);
    out.markBegan(65);
    expect(out.hasStarted(1)).toBe(true);
    expect(out.hasStarted(2)).toBe(false);
  });

  test('a tool result and its body are never spoken, tag or not', async () => {
    const r = await rig();
    r.feed.push(user(), record('tool-result', 'r1', '<voice>LEAK.</voice> body'), said('<voice>Fine.</voice>'));
    await r.run(600);
    expect(r.spoken).toEqual(['Fine.']);
  });

  test('a rebuilt tail is followed again from its end with a fresh reader, after one tick', async () => {
    const r = await rig();
    r.feed.push(user(), said('<voice>Before.</voice>'));
    await r.run(400);
    r.feed.push({ type: 'reset', epoch: 2 });
    await settle();
    await r.run(TICK_MS * 2);
    expect(r.feed.subscribed).toHaveLength(2);
    expect(r.feed.subscribed[1]?.from).toBe('end');
    // The rebuilt tail replays the turn: said before, so silent now.
    r.feed.push(said('<voice>Before.</voice> <voice>More.</voice>'));
    await r.run(600);
    expect(r.spoken).toEqual(['Before.']);
    r.feed.push(user('u9'), said('<voice>Next.</voice>', 'a9'));
    await r.run(600);
    expect(r.spoken).toEqual(['Before.', 'Next.']);
  });

  test('the following ends with the stream, and a feed that cannot be followed is logged by code, never by words', async () => {
    const r = await rig();
    expect(r.feed.open).toBe(1);
    r.stream.close();
    await settle();
    expect(r.feed.open).toBe(0);
    expect(r.released).toBe(1);

    const logged: { message: string; fields?: unknown }[] = [];
    const broken = await rig({ feed: fakeFeed({ failWith: new RangeError('no such ferret') }), logged });
    expect(logged.find(entry => entry.message === 'voice.stream.tail_lost')?.fields).toEqual({
      stream: 's1',
      reason: 'RangeError',
    });
    // The stream itself goes on.
    expect(broken.closes).toEqual([]);
  });

  test('a stream that did not ask for the machine voice, a test stream and a daemon without the feed follow nothing', async () => {
    const feed = fakeFeed();
    await rig({ feed, start: { ...CHAT, reply: undefined } });
    await rig({ feed, start: { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' } });
    await rig({ feed, noTail: true });
    expect(feed.subscribed).toEqual([]);
  });
});

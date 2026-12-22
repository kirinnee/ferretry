import { describe, expect, test } from 'bun:test';
import type { FerretId, TailEvent } from '../../../contract/index.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, nextId, settle, tailRig } from './support.ts';

const FILE = '/home/x/.claude/projects/oak.jsonl';
const wire = (n: number): string => `r${n}`;
const lines = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => line(wire(from + i))).join('');

/** Settles the log, the window refresh and the stream: a few turns of the loop is what a record needs. */
const catchUp = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await settle();
};

/** A reader of the mirror's feed: every record id it hears, and every reset. */
function listen(feed: ReturnType<typeof createTailMirror>['feed'], ferret = 'oak') {
  const heard: string[] = [];
  const controller = new AbortController();
  const events: TailEvent[] = [];
  const done = (async () => {
    for await (const event of feed.subscribe(ferret as FerretId, { epoch: 1, seq: 0 }, { signal: controller.signal })) {
      events.push(event);
      heard.push(event.type === 'reset' ? `reset${event.epoch}` : event.record.recordId);
    }
  })();
  return {
    heard,
    events,
    stop: async () => {
      controller.abort();
      await done;
    },
  };
}

async function wired() {
  const rig = tailRig();
  rig.host.start();
  const mirror = createTailMirror({ newId: nextId, clock: rig.time });
  const first = await rig.connect();
  expect(await mirror.link(first.peer)).toBe(true);
  return { rig, mirror, first };
}

describe('the mirror and the Tail host over a real bus', () => {
  test('attach tails the transcript; what is written arrives in the daemon, once each, in order', async () => {
    const { rig, mirror } = await wired();
    rig.files.append(FILE, lines(1, 3));
    const head = await mirror.attach('oak', 'fake', FILE);
    expect(head).toBeNull(); // nothing was in the log yet
    const reading = listen(mirror.feed);
    await catchUp();
    rig.files.append(FILE, lines(4, 5));
    await catchUp();
    await reading.stop();
    expect(reading.heard).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
    expect(mirror.linked()).toBe(true);
  });

  test('H17: the link drops 30 s mid-reply and returns: every record once, none lost, none twice, resumed by version', async () => {
    const { rig, mirror, first } = await wired();
    await mirror.attach('oak', 'fake', FILE);
    rig.files.append(FILE, lines(1, 5));
    await catchUp();
    const reading = listen(mirror.feed);
    await catchUp();

    // Mid-reply: more is written and the link is cut before it has all been heard.
    rig.files.append(FILE, lines(6, 10));
    first.daemonT.close();
    mirror.unlink();
    rig.files.append(FILE, lines(11, 20));
    await catchUp();
    await rig.time.advance(30_000);
    await catchUp();

    const second = await rig.connect();
    expect(await mirror.link(second.peer)).toBe(true);
    await catchUp();
    await reading.stop();

    expect(reading.heard).toEqual(Array.from({ length: 20 }, (_, i) => wire(i + 1)));
    // It asked for what was newer than what it held, not for everything.
    const reads = second.daemonT.sent
      .filter(frame => frame.t === 'req' && frame.method === 'tails.read')
      .map(frame => (frame as unknown as { body: { after: number } }).body.after);
    expect(reads.length).toBeGreaterThan(0);
    expect(Math.min(...reads)).toBeGreaterThanOrEqual(5);
  });

  test('H15: a host that crashed rebuilds every tail from the log, reads on from the saved offset and loses nothing', async () => {
    const { rig, mirror, first } = await wired();
    const second = 'elm';
    await mirror.attach('oak', 'fake', FILE);
    await mirror.attach(second, 'fake', '/x/elm.jsonl');
    rig.files.append(FILE, lines(1, 4));
    rig.files.append('/x/elm.jsonl', lines(1, 2));
    await catchUp();
    const rows = (): number => (rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get() as { n: number }).n;
    expect(rows()).toBe(6);
    const readsBefore = rig.files.reads.length;

    first.daemonT.close();
    mirror.unlink();
    const host = await rig.restart('boot-2');
    host.start();
    rig.files.append(FILE, lines(5, 6)); // written while no host ran
    const again = await rig.connect(host);
    expect(await mirror.link(again.peer)).toBe(true);
    await catchUp();

    expect(rows()).toBe(8);
    const afterCrash = rig.files.reads.slice(readsBefore).filter(read => read.file === FILE);
    const bytesOf4 = lines(1, 4).length;
    // A saved offset is trusted over its last line, read again with the data: the read may start that line early, never earlier.
    expect(afterCrash.every(read => read.from >= bytesOf4 - lines(4, 4).length)).toBe(true);
    const reading = listen(mirror.feed);
    await catchUp();
    await reading.stop();
    expect(reading.heard).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
  });

  test('H15, abruptly: a host killed outright with progress it had not saved loses no record and doubles none', async () => {
    const { rig, mirror, first } = await wired();
    await mirror.attach('oak', 'fake', FILE);
    // The second line repeats a record: it stores no row, so the progress it made waits to be saved (and is never flushed).
    rig.files.append(FILE, line('a') + line('a'));
    await catchUp();
    const ids = (): string[] =>
      (rig.db.raw.query('SELECT record_id AS id FROM tail_log ORDER BY g').all() as { id: string }[]).map(
        row => row.id,
      );
    expect(ids()).toEqual(['a']);

    first.daemonT.close();
    mirror.unlink();
    const host = rig.crash('boot-2'); // no stop, no flush
    host.start();
    rig.files.append(FILE, line('b'));
    const again = await rig.connect(host);
    expect(await mirror.link(again.peer)).toBe(true);
    await catchUp();

    expect(ids()).toEqual(['a', 'b']);
    const reading = listen(mirror.feed);
    await catchUp();
    await reading.stop();
    expect(reading.heard).toEqual(['a', 'b']);
  });

  test('a daemon that restarts finds the host still running: its first resume rebuilds the window in one reset page, so a reader hears the whole run', async () => {
    const { rig, first } = await wired();
    const before = createTailMirror({ newId: nextId, clock: rig.time });
    await before.link(first.peer);
    await before.attach('oak', 'fake', FILE);
    rig.files.append(FILE, lines(1, 6));
    await catchUp();

    first.daemonT.close();
    const fresh = createTailMirror({ newId: nextId, clock: rig.time });
    const second = await rig.connect();
    expect(await fresh.link(second.peer)).toBe(true);
    await catchUp();

    const reading = listen(fresh.feed);
    await catchUp();
    await reading.stop();
    expect(reading.heard).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
  });

  test('registers changes reach the mirror, and a return hands over what changed while it was away', async () => {
    const seen: string[] = [];
    const rig = tailRig();
    rig.host.start();
    const mirror = createTailMirror({
      newId: nextId,
      clock: rig.time,
      onRegisters: (ferret, registers) => seen.push(`${ferret}:${registers.turn?.value.state ?? '-'}`),
    });
    const conn = await rig.connect();
    await mirror.link(conn.peer);
    await mirror.attach('oak', 'fake', FILE);
    expect(mirror.registers('oak')).toBeUndefined();

    rig.files.append(FILE, line('a', 'hi', 'working'));
    await catchUp();
    expect(mirror.registers('oak')?.turn?.value.state).toBe('working');

    conn.daemonT.close();
    mirror.unlink();
    rig.files.append(FILE, line('b', 'done', 'idle'));
    await catchUp();
    expect(mirror.registers('oak')?.turn?.value.state).toBe('working'); // stale until the return
    const again = await rig.connect();
    await mirror.link(again.peer);
    await catchUp();
    expect(mirror.registers('oak')?.turn?.value.state).toBe('idle');
    expect(seen).toEqual(['oak:working', 'oak:idle']);
  });
});

describe('round 2: over a real bus', () => {
  const unreadable = { ok: false, error: { kind: 'failed', message: 'x' } } as const;
  /** Lets `ms` pass a second at a time with the loop turning in between: a retry chain needs both. */
  const passing = async (rig: ReturnType<typeof tailRig>, ms: number): Promise<void> => {
    for (let i = 0; i < ms / 1_000; i += 1) {
      await rig.time.advance(1_000);
      await catchUp();
    }
  };

  test('a head that fails to read after a reconnect is not an empty log: link says false and the tail is caught up when it answers', async () => {
    let down = false;
    const rig = tailRig({}, reader => ({
      ...reader,
      head: async ferret => (down ? unreadable : await reader.head(ferret)),
    }));
    rig.host.start();
    const mirror = createTailMirror({ newId: nextId, clock: rig.time });
    const first = await rig.connect();
    await mirror.link(first.peer);
    rig.files.append(FILE, lines(1, 4));
    await mirror.attach('oak', 'fake', FILE);
    await catchUp();
    const reading = listen(mirror.feed);
    await catchUp();
    first.daemonT.close();
    mirror.unlink();
    down = true;
    rig.files.append(FILE, lines(5, 6));
    const second = await rig.connect();
    expect(await mirror.link(second.peer)).toBe(false);
    down = false;
    await passing(rig, 20_000);
    await reading.stop();
    expect(reading.heard).toEqual(Array.from({ length: 6 }, (_, i) => wire(i + 1)));
  });

  test('a head that is only a checkpoint (no rows yet) is caught up: nothing is read or retried, and link is whole', async () => {
    const rig = tailRig();
    rig.host.start();
    expect(
      (
        await rig.writer.checkpoint({
          ferret: 'oak' as FerretId,
          sourceOffset: 0,
          cursors: '{"version":1,"transcriptOffset":0,"sources":{}}',
          registers: '{}',
          records: [],
        })
      ).ok,
    ).toBe(true);
    const mirror = createTailMirror({ newId: nextId, clock: rig.time });
    const first = await rig.connect();
    await mirror.link(first.peer);
    expect(await mirror.attach('oak', 'fake', FILE)).toBeNull();
    const reads = (conn: typeof first): number =>
      conn.daemonT.sent.filter(frame => frame.t === 'req' && frame.method === 'tails.read').length;
    await passing(rig, 5_000);
    expect(reads(first)).toBe(0);
    first.daemonT.close();
    mirror.unlink();
    const second = await rig.connect();
    expect(await mirror.link(second.peer)).toBe(true);
    await passing(rig, 5_000);
    expect(reads(second)).toBe(0);
    rig.files.append(FILE, lines(1, 2));
    const reading = listen(mirror.feed);
    await catchUp();
    await reading.stop();
    expect(reading.heard).toEqual(['r1', 'r2']);
  });
});

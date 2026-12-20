import { describe, expect, test } from 'bun:test';
import type { FerretId, TailEvent } from '../../../contract/index.ts';
import type { TailLogReader } from '../../../daemon/lib/tail-log/reader.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, nextId, settle, tailRig } from './support.ts';

/** Records `a1…aN` of a ferret, one transcript line each. */
const lines = (prefix: string, from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => line(`${prefix}${from + i}`)).join('');

const turns = async (n: number): Promise<void> => {
  for (let turn = 0; turn < n; turn += 1) await settle();
};

/** Runs the loop (and the clock) until `done` holds, or fails after `limit` turns. */
async function until(
  rig: { time: { advance(ms: number): Promise<void> | void } },
  done: () => boolean,
  limit = 400,
): Promise<void> {
  for (let turn = 0; turn < limit && !done(); turn += 1) {
    await settle();
    if (turn % 5 === 4) await rig.time.advance(1_000);
  }
  expect(done()).toBe(true);
}

/** Every record id a feed delivers for a ferret, and whether a reset came: it follows until stopped. */
function follow(mirror: ReturnType<typeof createTailMirror>, ferret: string) {
  const heard: string[] = [];
  const controller = new AbortController();
  const done = (async () => {
    try {
      for await (const event of mirror.feed.subscribe(
        ferret as FerretId,
        { epoch: 1, seq: 0 },
        { signal: controller.signal },
      ) as AsyncIterable<TailEvent>)
        heard.push(event.type === 'reset' ? 'reset' : event.record.recordId);
    } catch {
      heard.push('no-tail');
    }
  })();
  return {
    heard,
    stop: async () => {
      controller.abort();
      await done;
    },
  };
}

describe('300 tails behind one link (S4)', () => {
  test('a fresh mirror attaches all 300 tails, reports success only then, and every tail then streams live', async () => {
    const rig = tailRig();
    rig.host.start();
    const first = createTailMirror({ newId: nextId, clock: rig.time });
    const one = await rig.connect();
    await first.link(one.peer);
    const names = Array.from({ length: 300 }, (_, i) => `f${i}`);
    for (const name of names) {
      rig.files.append(`/x/${name}.jsonl`, lines('a', 1, 2));
      await first.attach(name, 'fake', `/x/${name}.jsonl`);
    }
    await turns(10);
    one.daemonT.close();
    first.unlink();

    // The daemon restarts: a new mirror finds 300 tails on the host.
    const fresh = createTailMirror({ newId: nextId, clock: rig.time });
    const two = await rig.connect();
    expect(await fresh.link(two.peer)).toBe(true);
    const readers = names.map(name => follow(fresh, name));
    // `true` means the link is whole: every tail is attached and holds what the host has.
    await until(rig, () => readers.every(reader => reader.heard.length >= 2));
    for (const name of names) rig.files.append(`/x/${name}.jsonl`, lines('b', 1, 1));
    await until(rig, () => readers.every(reader => reader.heard.includes('b1')));
    for (const reader of readers) await reader.stop();
    for (const reader of readers) expect(reader.heard).toEqual(['a1', 'a2', 'b1']);
  }, 120_000);
});

describe('a drop across more records than the window keeps (H17)', () => {
  test('250 records written during a 30 s drop: afterwards all 255 are committed and the mirror ends on the newest, none twice', async () => {
    const rig = tailRig();
    rig.host.start();
    const mirror = createTailMirror({ newId: nextId, clock: rig.time });
    const first = await rig.connect();
    await mirror.link(first.peer);
    await mirror.attach('oak', 'fake', '/x/oak.jsonl');
    rig.files.append('/x/oak.jsonl', lines('r', 1, 5));
    await turns(8);
    const reading = follow(mirror, 'oak');
    await turns(4);

    first.daemonT.close();
    mirror.unlink();
    rig.files.append('/x/oak.jsonl', lines('r', 6, 255));
    await turns(20);
    await rig.time.advance(30_000);
    await turns(10);
    const second = await rig.connect();
    expect(await mirror.link(second.peer)).toBe(true);
    await until(rig, () => reading.heard.at(-1) === 'r255');
    await reading.stop();

    // Every record once, in order, none skipped and none repeated: the reader was never reset, because the mirror pushed each
    // committed record through its window from the log, in versions, though the window itself keeps only the newest 200.
    expect(reading.heard).toEqual(Array.from({ length: 255 }, (_, n) => `r${n + 1}`));
  }, 60_000);
});

describe('a log page that is shorter than a full one is not the end', () => {
  const twoRows = (reader: TailLogReader): TailLogReader => ({
    ...reader,
    page: async (ferret, epoch, after) => {
      const page = await reader.page(ferret, epoch, after);
      return page.ok ? { ok: true, value: { ...page.value, rows: page.value.rows.slice(0, 2) } } : page;
    },
  });

  test('a host whose reader answers two rows a page still warms all six records', async () => {
    const rig = tailRig({}, twoRows);
    rig.host.start();
    const mirror = createTailMirror({ newId: nextId, clock: rig.time });
    const conn = await rig.connect();
    await mirror.link(conn.peer);
    await mirror.attach('oak', 'fake', '/x/oak.jsonl');
    rig.files.append('/x/oak.jsonl', lines('r', 1, 6));
    await turns(10);
    conn.daemonT.close();
    mirror.unlink();

    const fresh = createTailMirror({ newId: nextId, clock: rig.time });
    const again = await rig.connect();
    await fresh.link(again.peer);
    const reading = follow(fresh, 'oak');
    await until(rig, () => reading.heard.at(-1) === 'r6');
    await reading.stop();
    expect(reading.heard.filter(id => id !== 'reset')).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
  });

  test('a read that fails once is tried again; the window is not marked loaded from nothing', async () => {
    let fail = 2;
    const flaky = (reader: TailLogReader): TailLogReader => ({
      ...reader,
      page: async (ferret, epoch, after) => {
        if (fail > 0 && after < 3) {
          fail -= 1;
          return { ok: false, error: { kind: 'failed', message: 'the worker is busy' } } as never;
        }
        return await reader.page(ferret, epoch, after);
      },
    });
    const rig = tailRig({}, flaky);
    rig.host.start();
    const mirror = createTailMirror({ newId: nextId, clock: rig.time });
    const conn = await rig.connect();
    await mirror.link(conn.peer);
    await mirror.attach('oak', 'fake', '/x/oak.jsonl');
    rig.files.append('/x/oak.jsonl', lines('r', 1, 4));
    await turns(10);
    conn.daemonT.close();
    mirror.unlink();
    fail = 2;

    const fresh = createTailMirror({ newId: nextId, clock: rig.time });
    const again = await rig.connect();
    // The host's log answers badly twice: the mirror asks again after a pause, so the clock has to run while it waits.
    const linking = fresh.link(again.peer);
    await turns(5);
    const reading = follow(fresh, 'oak');
    await until(rig, () => reading.heard.at(-1) === 'r4');
    expect(await linking).toBe(true);
    await reading.stop();
    expect(reading.heard.filter(id => id !== 'reset')).toEqual(['r1', 'r2', 'r3', 'r4']);
  });
});

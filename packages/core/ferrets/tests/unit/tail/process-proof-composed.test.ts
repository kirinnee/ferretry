/**
 * The process proof over the REAL host and mirror: a real log, real fences, a scripted runner. What matters most: a row written by
 * the first process but read after the second started is never given to the second.
 */
import { expect, test } from 'bun:test';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { createProcessSpans } from '../../../tail/lib/process-spans.ts';
import { line, memoryFiles, nextId, placingTranslator, settle, tailRig } from './support.ts';

const FILE = '/demo/composed.jsonl';

async function world() {
  const files = memoryFiles({ sourced: true });
  const rig = tailRig({ files: { ...files, watch: () => () => {} }, translators: () => placingTranslator });
  files.append(FILE, '');
  const connection = await rig.connect();
  const mirror = createTailMirror({ clock: rig.time, newId: nextId });
  await mirror.link(connection.peer);
  await mirror.attach('oak', 'fake', FILE);
  await settle();
  const leave = mirror.view('oak')?.subscribe(() => {});
  const runner: { now: string | undefined } = { now: 'P1' };
  const spans = createProcessSpans({ identify: async () => runner.now, fence: ferret => mirror.fence(ferret) });
  /** The rows the mirror holds, each with what is proved of its writer. */
  const writers = (): Record<string, string | undefined> =>
    Object.fromEntries((mirror.view('oak')?.all() ?? []).map(row => [row.recordId, spans.processOf('oak', row)]));
  return {
    files,
    mirror,
    runner,
    spans,
    writers,
    write: async (...ids: string[]) => {
      files.append(FILE, ids.map(id => line(id)).join(''));
      await settle();
    },
    done: async () => {
      leave?.();
      mirror.unlink();
      await rig.host.stop();
    },
  };
}

test("rows written while one process ran are that process's once two brackets enclose them", async () => {
  const w = await world();
  await w.spans.observe('oak'); // P1, fence (log empty), P1
  await w.write('a', 'b');
  await w.spans.observe('oak'); // confirms (start, 2]
  await w.write('c');
  expect(w.writers()).toEqual({ a: 'P1', b: 'P1', c: undefined });
  await w.spans.observe('oak');
  expect(w.writers()).toEqual({ a: 'P1', b: 'P1', c: 'P1' });
  await w.done();
});

test("a row P1 wrote but that was read after P2 started is never P2's", async () => {
  const w = await world();
  await w.spans.observe('oak');
  await w.write('p1-early');
  await w.spans.observe('oak'); // (0,1] = P1
  await w.write('p1-late'); // written by P1, not yet bracketed
  w.runner.now = 'P2'; // P1 ends, P2 starts; the late row is still only in the file
  await w.spans.observe('oak'); // P2 read before the fence, P2 after: only OPENS at the fence that reads p1-late
  await w.write('p2-row');
  await w.spans.observe('oak'); // (fence, now] = P2
  const writers = w.writers();
  expect(writers['p1-early']).toBe('P1');
  expect(writers['p1-late']).toBeUndefined();
  expect(writers['p2-row']).toBe('P2');
  await w.done();
});

test('a replacement inside a bracket (P1 before, P2 after) proves neither side', async () => {
  const w = await world();
  await w.spans.observe('oak');
  await w.write('x');
  let reads = 0;
  const flipping = createProcessSpans({
    identify: async () => (reads++ % 2 === 0 ? 'P1' : 'P2'),
    fence: async () => ({ head: { epoch: 1, seq: 1 }, source: 'aaaaaaaaaaaaaaaa', attachment: 'A1', generation: 0 }),
  });
  expect(await flipping.observe('oak')).toBe(false);
  expect(
    flipping.processOf('oak', { version: { epoch: 1, seq: 1 }, source: { via: 'transcript', offset: 0, length: 1 } }),
  ).toBeUndefined();
  await w.done();
});

test('an unfinished last line refuses the fence, so nothing is proved from that bracket', async () => {
  const w = await world();
  await w.spans.observe('oak');
  w.files.append(FILE, '{"id":"unfinished"');
  await settle();
  expect(await w.spans.observe('oak')).toBe(false);
  expect(Object.values(w.writers())).not.toContain('P1');
  await w.done();
});

const OTHER = '/demo/other.jsonl';

test("a P1 row imported from an unread transcript after the first P2 fence is never P2's", async () => {
  // The reviewer's repro: P2 runs throughout; the first P2 bracket fences the OLD attachment; a later attach then imports P1's
  // history from a transcript nobody had read, at higher versions; the second P2 bracket must not claim it.
  const w = await world();
  w.runner.now = 'P2';
  await w.write('old');
  expect(await w.spans.observe('oak')).toBe(true); // first P2 fence: head (1,1), on FILE
  w.files.append(OTHER, line('p1-history-1') + line('p1-history-2')); // P1 wrote these before it ended; never read
  await w.mirror.attach('oak', 'fake', OTHER);
  await settle();
  expect(await w.spans.observe('oak')).toBe(true); // second P2 fence: head (1,3), on OTHER
  const writers = w.writers();
  expect(writers['p1-history-1']).not.toBe('P2');
  expect(writers['p1-history-2']).not.toBe('P2');
  expect(writers['p1-history-1']).toBeUndefined();
  expect(writers['p1-history-2']).toBeUndefined();
  await w.done();
});

test('an attach between two brackets closes the span, and proof reopens only with fresh brackets after it', async () => {
  const w = await world();
  await w.write('a');
  await w.spans.observe('oak');
  await w.write('b');
  await w.mirror.attach('oak', 'fake', OTHER); // a new attachment (an empty file)
  await settle();
  w.files.append(OTHER, line('c'));
  await settle();
  await w.spans.observe('oak');
  expect(w.writers()).toEqual({ a: undefined, b: undefined, c: undefined });
  w.files.append(OTHER, line('d'));
  await settle();
  await w.spans.observe('oak'); // fresh brackets on the new attachment: (fence 2, fence 3]
  expect(w.writers()).toEqual({ a: undefined, b: undefined, c: undefined, d: 'P1' });
  await w.done();
});

test('two transcripts interleaved: a row is only ever inside the span of its own source', async () => {
  const w = await world();
  w.files.append(OTHER, '');
  await w.spans.observe('oak'); // FILE, open
  await w.write('f1');
  await w.spans.observe('oak'); // (open, fence] on FILE
  await w.mirror.attach('oak', 'fake', OTHER);
  await settle();
  await w.spans.observe('oak'); // opens on OTHER
  w.files.append(OTHER, line('o1'));
  await settle();
  await w.spans.observe('oak'); // confirms on OTHER
  await w.mirror.attach('oak', 'fake', FILE);
  await settle();
  w.files.append(FILE, line('f2'));
  await settle();
  await w.spans.observe('oak');
  w.files.append(FILE, line('f3'));
  await settle();
  await w.spans.observe('oak');
  expect(w.writers()).toMatchObject({ f1: 'P1', o1: 'P1', f2: undefined, f3: 'P1' });
  await w.done();
});

test('a file that went away and came back at one path (A -> B -> A) is another generation: a row of its second reading is never inside the first P2 span', async () => {
  // The reviewer's repro over the real Tail host: no attach, both fences name source A and one attachment.
  const files = memoryFiles({ sourced: true });
  const rig = tailRig({ files, translators: () => placingTranslator }); // real watch: a write wakes the tap
  files.append(FILE, line('p1-row')); // object 1 = A
  const connection = await rig.connect();
  const mirror = createTailMirror({ clock: rig.time, newId: nextId });
  await mirror.link(connection.peer);
  await mirror.attach('oak', 'fake', FILE);
  await settle();
  const leave = mirror.view('oak')?.subscribe(() => {});
  const spans = createProcessSpans({ identify: async () => 'P2', fence: ferret => mirror.fence(ferret) });
  expect(await spans.observe('oak')).toBe(true); // P2's first fence: A, one row read
  files.replace(FILE, line('b-row')); // B: another file at the path, read by a wake (no fence, no attach)
  await settle();
  files.restore(FILE, line('p1-row') + line('late-a-row'), 1); // A again, with a row nobody had read
  await settle();
  expect(await spans.observe('oak')).toBe(true); // P2's second fence: A again, the same attachment
  const writers = Object.fromEntries(
    (mirror.view('oak')?.all() ?? []).map(row => [row.recordId, spans.processOf('oak', row)]),
  );
  expect(writers['late-a-row']).toBeUndefined();
  expect(writers['b-row']).toBeUndefined();
  leave?.();
  mirror.unlink();
  await rig.host.stop();
});

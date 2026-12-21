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
    fence: async () => ({ head: { epoch: 1, seq: 1 } }),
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

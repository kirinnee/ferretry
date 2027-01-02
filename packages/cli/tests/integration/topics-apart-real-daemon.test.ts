import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE VERBS OF TOPICS, ON AND OFF, on a real daemon with the real `fy`. With Topics on, `fy topic …` works and an item a ferret raised on
 * a topic is found by `fy topic items`. With Topics off, `fy topic …` is gone with a sentence, `fy agenda doc …` stays, and an item a
 * ferret raised is still listed (`fy agenda ls` / `fy agenda all`). Made-up titles only.
 */

setDefaultTimeout(240_000);

let scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-topics-apart-'));
});
afterAll(async () => {
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

const file = async (name: string, text: string): Promise<string> => {
  const path = join(scratch, name);
  await writeFile(path, text);
  return path;
};
const idOf = (out: string): string => /\b(A[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';
/** A topic as a command and a file name it: `T12` of `#T12`. */
const topicOf = (out: string): string => /#(T[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';

const ITEM = (extra: string) => `type: got-it
${extra}title: "Where to park the car"
overview:
  - {label: You wanted, text: "Parking near the old town."}
now: |
  The garage by the river has room.
tabs: not-needed
after: "Nothing more."
`;

describe('topics on', () => {
  let daemon: RealDaemon;
  beforeAll(async () => {
    daemon = await bootRealDaemon([{ id: 'ta-lead', mode: 'auto' }], {}, { workOn: true });
  });
  afterAll(async () => {
    await daemon?.dispose();
  });

  it('a topic made, an item linked to it listed by fy topic items and by fy agenda ls', async () => {
    const t = await daemon.fy('ta-lead', [
      'topic',
      'new',
      '--file',
      await file(
        't.yaml',
        'title: Parking\npremise: Where the cars go.\ntabs:\n  - { id: status, title: Status, type: status, body: ok }\n',
      ),
    ]);
    expect([t.code, t.err]).toEqual([0, '']);
    const topic = topicOf(t.out);
    const added = await daemon.fy('ta-lead', [
      'agenda',
      'add',
      '--file',
      await file('i.yaml', ITEM(`topic: ${topic}\n`)),
    ]);
    expect([added.code, added.err]).toEqual([0, '']);
    const items = await daemon.fy('ta-lead', ['topic', 'items', topic, '--state', 'open']);
    expect(items.code).toBe(0);
    expect(items.out).toContain('Where to park the car');
    const old = await daemon.fy('ta-lead', ['topic', 'agenda', 'ls', '--topic', topic]);
    expect(old.code).toBe(2);
    expect(old.err).toContain('fy topic items');
    // the list is the ferret's: an item with a topic stands in it beside one with none, and the number counts both
    const none = await daemon.fy('ta-lead', [
      'agenda',
      'add',
      '--file',
      await file('n.yaml', ITEM('').replace('car', 'van')),
    ]);
    expect([none.code, none.err]).toEqual([0, '']);
    const ls = await daemon.fy('ta-lead', ['agenda', 'ls']);
    expect(ls.code).toBe(0);
    expect(ls.out).toContain('2 open items in ta-lead');
    expect(ls.out).toContain('Where to park the car');
    expect(ls.out).toContain('Where to park the van');
    const all = await daemon.fy('ta-lead', ['agenda', 'all']);
    expect(all.out).toContain('Where to park the car');
  });
});

describe('topics off', () => {
  let daemon: RealDaemon;
  beforeAll(async () => {
    daemon = await bootRealDaemon(
      [{ id: 'tb-lead', mode: 'auto' }],
      {},
      { workOn: 'work: on\nplugins:\n  topics: off\n' },
    );
  });
  afterAll(async () => {
    await daemon?.dispose();
  });

  it('fy topic is gone with a sentence, fy agenda doc stays, and a raised item is still listed', async () => {
    const made = await file('x.yaml', 'title: Parking\npremise: Where the cars go.\ntabs: []\n');
    for (const args of [
      ['topic', 'ls'],
      ['topic', 'new', '--file', made],
      ['topic', 'items', 'T1'],
      ['topic', 'show', 'T1'],
    ]) {
      const ran = await daemon.fy('tb-lead', args);
      expect(ran.code, args.join(' ')).not.toBe(0);
      expect(`${ran.out}${ran.err}`, args.join(' ')).toMatch(/Topics is (turned )?off/iu);
    }
    const added = await daemon.fy('tb-lead', ['agenda', 'add', '--file', await file('j.yaml', ITEM(''))]);
    expect([added.code, added.err]).toEqual([0, '']);
    const id = idOf(added.out);
    const shown = await daemon.fy('tb-lead', ['agenda', 'doc', 'show', id]);
    expect([shown.code, shown.err]).toEqual([0, '']);
    const ls = await daemon.fy('tb-lead', ['agenda', 'ls']);
    expect(ls.code).toBe(0);
    expect(ls.out).toContain('1 open item in tb-lead');
    expect(ls.out).toContain('Where to park the car');
    const all = await daemon.fy('tb-lead', ['agenda', 'all']);
    expect(all.code).toBe(0);
    expect(all.out).toContain('Where to park the car');
    // with Topics off no page or footer names a topic verb
    for (const page of [ls.out, all.out, shown.out]) {
      expect(page).not.toContain('fy topic items');
      expect(page).not.toContain('fy topic agenda');
      expect(page).not.toMatch(/fy topic (new|show|put|ls)/u);
    }
  });
});

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE MAP (docs/map.md) with the real `fy` of a ferret and a real daemon: what it holds stands there with the steps it set itself, also after the daemon
 * started again, and the command that leaves a topic open says how a step is set.
 */

setDefaultTimeout(180_000);

const LEAD = 'mp-lead';
const OTHER = 'mp-other';
let daemon: RealDaemon;

beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: LEAD, mode: 'auto' },
      { id: OTHER, mode: 'auto' },
      { id: 'mp-help', mode: 'auto', parent: LEAD },
    ],
    {},
    { workOn: true, restartable: true },
  );
});
afterAll(async () => await daemon?.dispose());

const ran = async (who: string, ...args: readonly string[]): Promise<string> => {
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code, done.err]).toEqual([args.join(' '), 0, '']);
  return done.out;
};
const file = async (name: string, text: string): Promise<string> => {
  const path = join(daemon.home, '..', name);
  await writeFile(path, text);
  return path;
};
const idIn = (out: string, letter: 'A' | 'T' | 'F'): string => {
  const id = new RegExp(`\\b(${letter}[1-9][0-9]*)\\b`, 'u').exec(out)?.[1];
  if (id === undefined) throw new Error(`no id in: ${out}`);
  return id;
};
const topic = (title: string): string =>
  `title: ${title}\npremise: It is old.\ncontext: The storm took one.\ntabs:\n  - { id: status, title: Status, type: status, body: "Not begun." }\n`;
const lineOf = (map: string, start: string): string => map.split('\n').find(line => line.startsWith(start)) ?? map;

describe('fy map', () => {
  it('holds every topic and item with the step its ferret set, and the hint stands behind the write', async () => {
    const empty = await ran(LEAD, 'map');
    expect(empty).toContain('TOPIC none');
    expect(empty).not.toContain('MISSING');

    const made = await ran(LEAD, 'topic', 'new', '--file', await file('fence.yaml', topic('Garden fence')));
    const fence = idIn(made, 'T');
    expect(made).toContain(`\`fy map next ${fence} "<next step>"\``);
    const shed = idIn(await ran(LEAD, 'topic', 'new', '--file', await file('shed.yaml', topic('Shed roof'))), 'T');
    const added = await ran(
      LEAD,
      ...['agenda', 'add', '--file'],
      await file(
        'item.yaml',
        `type: got-it\ntopic: ${fence}\ntitle: Which posts\noverview:\n  - { label: Context, text: "Two fell." }\nnow: "It is measured."\ntabs: not-needed\nafter: Nothing more.\n`,
      ),
    );
    const item = idIn(added, 'A');
    expect(added).toContain(`\`fy map next ${fence} "<next step>"\``);

    await ran(LEAD, 'map', 'next', fence, 'buy eight posts');
    await ran(LEAD, 'map', 'add', 'the numbers by 5 PM');
    const map = await ran(LEAD, 'map');
    expect(lineOf(map, `TOPIC ${fence}`)).toContain('Garden fence | 1 open item | next: buy eight posts');
    expect(lineOf(map, `TOPIC ${shed}`)).toContain('Shed roof | next: not set');
    expect(lineOf(map, `ITEM ${item}`)).toContain('Which posts');
    expect(lineOf(map, 'NOTE')).toContain('the numbers by 5 PM');
    expect(map).toContain('OWED none');
    expect(map).toContain('This map is complete.');
  });

  it('is the same after the daemon started again, and the hook’s own command prints one part and then nothing', async () => {
    const before = await ran(LEAD, 'map');
    // It says on the side what it does.
    expect((await daemon.fy('owner', ['daemon', 'restart'])).code).toBe(0);
    const after = await ran(LEAD, 'map');
    const held = (map: string) =>
      map
        .split('\n')
        .filter(line => /^(TOPIC|ITEM|NOTE)/u.test(line))
        .map(line => line.replace(/ \| [^|]*(ago|now)$/u, ''));
    expect(held(after)).toEqual(held(before));
    expect(held(after).length).toBeGreaterThan(3);
    expect(await ran(LEAD, 'map', '--part', '1')).toContain('the numbers by 5 PM');
    expect(await ran(LEAD, 'map', '--part', '2')).toBe('');
  });

  it('is read by its ferret, its lead and a person, and by nobody else', async () => {
    await ran('mp-help', 'map');
    await ran(LEAD, 'map', 'mp-help');
    await ran('owner', 'map', LEAD);
    const refused = await daemon.fy(OTHER, ['map', LEAD]);
    expect(refused.code).toBe(1);
    expect(refused.out).toBe('');
  });
});

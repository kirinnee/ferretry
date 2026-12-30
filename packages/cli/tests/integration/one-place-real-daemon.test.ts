import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * TWO FOR ONE THING ARE JOINED, end to end and offline: a made-up ferret does what `agenda.md`, `topics.md` and `board.md` say of two items, two
 * topics and two tasks for one thing, with the REAL `fy` against a REAL `fyd`. The commands are the ones the texts name, and what the owner wrote stays.
 */
setDefaultTimeout(180_000);

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: true });
  scratch = await mkdtemp(join(tmpdir(), 'fy-one-place-'));
});
afterAll(async () => {
  await daemon?.dispose();
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

const file = async (name: string, text: string): Promise<string> => {
  const path = join(scratch, name);
  await writeFile(path, text);
  return path;
};
const lead = async (...args: string[]): Promise<string> => {
  const ran = await daemon.fy('fx-lead', args);
  expect([args.join(' '), ran.code, ran.code === 0 ? '' : ran.err]).toEqual([args.join(' '), 0, '']);
  return ran.out;
};
const idIn = (out: string, letter: 'A' | 'T' | 'F'): string => {
  const id = new RegExp(`\\b(${letter}[1-9][0-9]*)\\b`, 'u').exec(out)?.[1];
  if (id === undefined) throw new Error(`no id in: ${out}`);
  return id;
};
const topicFile = (title: string, body: string): string =>
  `title: ${title}\npremise: The garden fence.\ncontext: The old fence fell in a storm.\ntabs:\n  - { id: status, title: Status, type: status, body: "${body}" }\n`;
const itemFile = (topic: string, title: string, now: string): string =>
  `type: got-it\ntopic: ${topic}\ntitle: ${title}\noverview:\n  - { label: Context, text: "Your garden fence." }\nnow: "${now}"\ntabs: not-needed\nafter: Nothing more.\n`;

describe('two for one thing, joined with the commands the texts name', () => {
  it('two topics: the list shows both, the older is written anew with all of it, the other says where it went', async () => {
    const older = idIn(
      await lead('topic', 'new', '--file', await file('a.yaml', topicFile('Garden fence', 'Posts are bought.'))),
      'T',
    );
    const other = idIn(
      await lead(
        'topic',
        'new',
        '--file',
        await file('b.yaml', topicFile('New wood for outside', 'Only cedar, you said.')),
      ),
      'T',
    );
    const list = await lead('topic', 'ls');
    expect(list).toContain('Garden fence');
    expect(list).toContain('New wood for outside');
    const whole = await lead('topic', 'show', older, '--yaml');
    await lead(
      'topic',
      'put',
      older,
      '--file',
      await file('a2.yaml', whole.replace('Posts are bought.', 'Posts are bought. Only cedar, you said.')),
    );
    const empty = await lead('topic', 'show', other, '--yaml');
    await lead(
      'topic',
      'put',
      other,
      '--file',
      await file('b2.yaml', empty.replace('Only cedar, you said.', `"Now in #${older}."`)),
    );
    expect(await lead('topic', 'show', older)).toContain('Only cedar, you said.');
    expect(await lead('topic', 'show', other)).toContain(`Now in #${older}.`);
  });

  it('two items: all of it stands on the older one, and the other leaves the list with a note', async () => {
    const topic = idIn(
      await lead('topic', 'new', '--file', await file('c.yaml', topicFile('Shed roof', 'It leaks.'))),
      'T',
    );
    const older = idIn(
      await lead(
        'agenda',
        'add',
        '--file',
        await file('d.yaml', itemFile(topic, 'The roof is measured', 'It is four metres.')),
      ),
      'A',
    );
    const other = idIn(
      await lead(
        'agenda',
        'add',
        '--file',
        await file('e.yaml', itemFile(topic, 'Slates for the shed', 'They cost 90.')),
        '--new',
        '--reason',
        'it is about the price',
      ),
      'A',
    );
    const whole = await lead('agenda', 'show', older, '--yaml');
    await lead(
      'agenda',
      'put',
      older,
      '--file',
      await file('d2.yaml', whole.replace('It is four metres.', 'It is four metres. Slates cost 90.')),
    );
    await lead('agenda', 'dismiss', other, '--note', `now in ^${older}`);
    const all = await lead('agenda', 'all');
    expect(all).toContain('The roof is measured');
    expect(all).not.toContain('Slates for the shed');
    expect(await lead('agenda', 'show', older, '--yaml')).toContain('Slates cost 90.');
  });

  it('two tasks: a word finds the like one, the other one’s words go to the older, and the other is dropped with where it went', async () => {
    // The ferret's work has no project here, and that board starts off.
    expect((await daemon.fy('owner', ['board', 'on', '--project', 'unfiled'])).code).toBe(0);
    const make = async (title: string, ask: string): Promise<string> =>
      idIn(
        await lead(
          ...['task', 'new', '--kind', 'feature', '--title', title],
          ...['--ask', ask, '--ask-source', 'chat', '--new'],
        ),
        'F',
      );
    const older = await make('Paint the gate', 'paint the gate green');
    const other = await make('Green garden gate', 'and the garden gate in green please');
    expect(await lead('board', '--all', '--query', 'gate')).toContain(older);
    await lead('task', 'clarify', older, 'and the garden gate in green please', '--source', other);
    await lead('task', 'drop', other, '--reason', `now in &${older}`);
    expect(await lead('task', 'show', older, '--yaml')).toContain('and the garden gate in green please');
    expect(await lead('board', '--all', '--query', 'gate')).not.toContain('Green garden gate');
  });
});

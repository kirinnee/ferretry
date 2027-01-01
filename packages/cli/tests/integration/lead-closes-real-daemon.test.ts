import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A LEAD CLOSES AN ITEM OF THE FERRET IT STARTED, end to end and offline, with the REAL `fy` against a REAL `fyd`: the lead above puts a helper's item away with a
 * note and it leaves the helper's list; every other ferret is refused with the sentence of the rule, and the item is left as it was.
 */
setDefaultTimeout(180_000);

const HARBOUR = '55555555-5555-4555-8555-555555555555';

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'fx-reed', mode: 'auto', project: HARBOUR },
      { id: 'fx-moss', mode: 'auto', project: HARBOUR, parent: 'fx-reed' },
      { id: 'fx-fern', mode: 'auto', project: HARBOUR, parent: 'fx-reed' },
      { id: 'fx-sage', mode: 'auto', project: HARBOUR },
    ],
    {},
    { workOn: true },
  );
  scratch = await mkdtemp(join(tmpdir(), 'fy-lead-closes-'));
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
const ran = async (who: string, ...args: string[]): Promise<string> => {
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code, done.code === 0 ? '' : done.err]).toEqual([args.join(' '), 0, '']);
  return done.out;
};
const itemIn = (out: string): string => {
  const id = /\b(A[1-9][0-9]*)\b/u.exec(out)?.[1];
  if (id === undefined) throw new Error(`no id in: ${out}`);
  return id;
};
const stored = <Row>(sql: string): Row[] => {
  const db = new Database(join(daemon.home, 'state/asks/asks.sqlite'), { readonly: true });
  try {
    return db.query<Row, []>(sql).all();
  } finally {
    db.close();
  }
};
/**
 * An item the ferret raised before it was started below a lead: a ferret that is a helper now can raise none, so the row is moved onto it where the
 * daemon keeps it, as an item of before stands.
 */
const ofHelper = (id: string, ferret: string): void => {
  const db = new Database(join(daemon.home, 'state/asks/asks.sqlite'));
  try {
    db.run('UPDATE asks SET from_ferret = ? WHERE id = ?', [ferret, Number(id.slice(1))]);
  } finally {
    db.close();
  }
};
const all = (): unknown[] => stored('SELECT id, kind, title, state, version FROM asks ORDER BY id');
const stateOf = (id: string): string | undefined =>
  stored<{ state: string }>(`SELECT state FROM asks WHERE id = ${id.slice(1)}`)[0]?.state;
/** What a ferret reads when its command is refused; nothing was written. */
const refused = async (who: string, ...args: string[]): Promise<string> => {
  const before = all();
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code === 0]).toEqual([args.join(' '), false]);
  expect(all()).toEqual(before);
  return done.err + done.out;
};
const answered = async (id: string, words: string): Promise<void> => {
  const { etag } = JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text) as { etag: string };
  const given = await daemon.call(
    'POST',
    `/v1/agendas/${id}/answer`,
    { etag, reply: { type: 'choice', choice: 'first', text: words } },
    { 'x-fy-request-id': crypto.randomUUID() },
  );
  expect([given.status, given.status === 200 ? '' : given.text]).toEqual([200, '']);
};
const asks = (title: string): string =>
  [
    'type: choice',
    `newTopic: ${title}`,
    `title: ${title}`,
    'overview:',
    '  - { label: Context, text: "The shop has none now." }',
    'now: "The shop has none now. We looked at two of them last week, and both are kept for us until Friday.\\n\\nPick one of the two, then I order it."',
    'options:',
    '  - { label: First, detail: It is near. }',
    '  - { label: Second, detail: It is far. }',
    'recommended: First',
    'why: It is nearer.',
    'tabs: not-needed',
    'after: Nothing more.',
    '',
  ].join('\n');
const note = (title: string): string =>
  [
    'type: got-it',
    `newTopic: ${title}`,
    `title: ${title}`,
    'overview:',
    '  - { label: Context, text: "The shop has none now." }',
    'now: "The paint is dry.\\n\\nNothing is left to do on it."',
    'tabs: not-needed',
    'after: Nothing more.',
    '',
  ].join('\n');

describe('a lead above closes the item of its helper', () => {
  it('types the plain command: the item goes from the helper’s list, the Undo line comes back, and everyone else reads that nothing is there', async () => {
    const mine = itemIn(
      await ran('fx-sage', 'agenda', 'add', '--file', await file('paint.yaml', note('Paint of the door'))),
    );
    ofHelper(mine, 'fx-moss');
    expect(stateOf(mine)).toBe('open');

    // The helper beside it, another lead, and its own lead with no note: nothing changes; the first two read that nothing is there.
    for (const who of ['fx-fern', 'fx-sage'])
      expect(await refused(who, 'agenda', 'dismiss', mine, '--note', 'not needed')).toContain('not found');
    await refused('fx-reed', 'agenda', 'dismiss', mine);
    expect(stateOf(mine)).toBe('open');

    const said = await ran('fx-reed', 'agenda', 'dismiss', mine, '--note', 'the door is done');
    expect(stateOf(mine)).not.toBe('open');
    expect(await ran('fx-moss', 'agenda', 'ls')).not.toContain(mine);
    expect(said).toContain(`fy agenda merge --undo ${mine}`);
    await ran('fx-reed', 'agenda', 'merge', '--undo', mine);
    expect(stateOf(mine)).toBe('open');
  });

  it('its lead closes an item the owner wrote on too; a ferret beside it reads that nothing is there', async () => {
    const asked = itemIn(
      await ran('fx-sage', 'agenda', 'add', '--file', await file('rent.yaml', asks('Rent of the cold room'))),
    );
    ofHelper(asked, 'fx-moss');
    await answered(asked, 'ask for the winter price');
    const before = stateOf(asked);
    expect(await refused('fx-fern', 'agenda', 'dismiss', asked, '--note', 'not needed')).toContain('not found');
    const closed = await ran('fx-reed', 'agenda', 'dismiss', asked, '--note', 'not needed any more');
    expect(stateOf(asked)).not.toBe(before);
    // Nothing is lost: it opens again as it was, with their words.
    expect(closed).toContain(`fy agenda merge --undo ${asked}`);
    await ran('fx-reed', 'agenda', 'merge', '--undo', asked);
    expect(stateOf(asked)).toBe(before);
    expect((await daemon.call('GET', `/v1/agendas/${asked}`)).text).toContain('ask for the winter price');
  });
});

it('the owner puts an item off until its time and brings it back; its ferret may do neither', async () => {
  const mine = itemIn(
    await ran('fx-sage', 'agenda', 'add', '--file', await file('lamp.yaml', note('Lamp over the door'))),
  );
  const sleeps = () =>
    stored<{ until: string | null }>(`SELECT snoozed_until AS until FROM asks WHERE id = ${mine.slice(1)}`)[0]?.until;
  const before = Date.now();
  const other = itemIn(
    await ran('fx-sage', 'agenda', 'add', '--file', await file('hinge.yaml', asks('Hinge of the gate'))),
  );
  const said = await ran('owner', 'agenda', 'snooze', mine, '--for', '4h', '--session', 'fx-sage');
  expect(said).toContain('snoozed until');
  // The number behind every act is the Agenda's: the other item stands open, this one is put off.
  expect(said).toContain('1 open item in fx-sage, 1 put off');
  expect(await ran('owner', 'agenda', 'ls', '--session', 'fx-sage')).toContain('1 open item in fx-sage, 1 put off\n');
  const until = Date.parse(sleeps() ?? '');
  expect(until).toBeGreaterThanOrEqual(before + 4 * 3_600_000 - 60_000);
  expect(until).toBeLessThanOrEqual(Date.now() + 4 * 3_600_000 + 60_000);
  await refused('fx-sage', 'agenda', 'unsnooze', mine);
  expect(await ran('owner', 'agenda', 'unsnooze', mine, '--session', 'fx-sage')).toContain('2 open items in fx-sage\n');
  expect(sleeps()).toBeNull();
  await refused('fx-sage', 'agenda', 'snooze', mine, '--for', '4h');
  expect(stateOf(mine)).toBe('open');
  expect(await ran('owner', 'agenda', 'dismiss', other, '--session', 'fx-sage')).toContain('1 open item in fx-sage\n');
});

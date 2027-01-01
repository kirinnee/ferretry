import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * AN ITEM BELONGS TO ITS FERRET, end to end and offline, with the REAL `fy` against a REAL `fyd`: two ferrets of one project may ask the owner the same
 * thing, each on its own item, and each hears the answer to its own. A ferret is told of its own doubles alone, and takes no item of another one.
 */
setDefaultTimeout(180_000);

const HARBOUR = '44444444-4444-4444-8444-444444444444';

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'fx-gale', mode: 'auto', project: HARBOUR },
      { id: 'fx-heron', mode: 'auto', project: HARBOUR },
      { id: 'fx-cedar', mode: 'auto', project: HARBOUR },
    ],
    {},
    { workOn: true },
  );
  scratch = await mkdtemp(join(tmpdir(), 'fy-own-agenda-'));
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
/** Every item and topic with its state and version: a refusal leaves all of them as they were. */
const all = (): unknown[] => stored('SELECT id, kind, title, state, version FROM asks ORDER BY id');
/** What a ferret reads when its command is refused; nothing was written. */
const refused = async (who: string, ...args: string[]): Promise<string> => {
  const before = all();
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code === 0]).toEqual([args.join(' '), false]);
  expect(all()).toEqual(before);
  return done.err + done.out;
};
const sentTo = (words: string): string[] =>
  stored<{ payload: string }>("SELECT payload FROM outbox WHERE kind = 'deliver'")
    .map(each => JSON.parse(each.payload) as { ferret: string; text: string })
    .filter(each => each.text.includes(words))
    .map(each => each.ferret)
    .sort();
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
const openOf = (ferret: string): number =>
  stored<{ n: number }>(
    `SELECT count(*) AS n FROM asks WHERE state = 'open' AND kind = 'agenda' AND from_ferret = '${ferret}'`,
  )[0]?.n ?? -1;
const stateOf = (id: string): string | undefined =>
  stored<{ state: string }>(`SELECT state FROM asks WHERE id = ${id.slice(1)}`)[0]?.state;
const asks = (title: string, words: string, topic = title): string =>
  [
    'type: choice',
    `newTopic: ${topic}`,
    `title: ${title}`,
    'overview:',
    '  - { label: Context, text: "The shop has none now." }',
    `now: "> ${words}\\n\\nThe shop has none now. We looked at two of them last week, and both are kept for us until Friday.\\n\\nPick one of the two, then I order it."`,
    'options:',
    '  - { label: First, detail: It is near. }',
    '  - { label: Second, detail: It is far. }',
    'recommended: First',
    'why: It is nearer.',
    'tabs: not-needed',
    'after: Nothing more.',
    '',
  ].join('\n');
const BELONGS = 'belongs to its ferret';

describe('two ferrets of one project', () => {
  it('ask the same thing on the same topic name: two items, no word of the other one, and each hears the answer to its own alone', async () => {
    const rent = await file('rent.yaml', asks('Rent of the cold room', 'What is the rent of the cold room?'));
    const theirs = itemIn(await ran('fx-gale', 'agenda', 'add', '--file', rent));

    const said = await ran('fx-heron', 'agenda', 'add', '--file', rent);
    const mine = itemIn(said);
    expect(mine).not.toBe(theirs);
    for (const word of ['fx-gale', theirs, '--same', 'other ferrets']) expect(said).not.toContain(word);
    expect([openOf('fx-gale'), openOf('fx-heron')]).toEqual([1, 1]);

    await answered(theirs, 'ask for the winter price');
    expect(sentTo('ask for the winter price')).toEqual(['fx-gale']);
    expect([openOf('fx-gale'), openOf('fx-heron')]).toEqual([0, 1]);
    await answered(mine, 'take the small one');
    expect(sentTo('take the small one')).toEqual(['fx-heron']);
  });

  it('a topic like one of another ferret is made with no word of it', async () => {
    const shop = (title: string): string =>
      `title: ${title}\npremise: Where does it open?\ncontext: The first one is full.\ntabs:\n  - { id: status, title: Status, type: status, body: "Not begun." }\n`;
    await ran('fx-gale', 'topic', 'new', '--file', await file('shop.yaml', shop('Second shop at the harbour')));
    const like = await file('like.yaml', shop('The second harbour shop'));
    expect(await ran('fx-heron', 'topic', 'new', '--file', like)).not.toContain('fx-gale');
  });
});

describe('a ferret and its own agenda', () => {
  it('is told of its own open question under a like one, with the command that joins the two', async () => {
    const van = await file('van.yaml', asks('Pay of the driver', 'What does a driver earn?'));
    const first = itemIn(await ran('fx-heron', 'agenda', 'add', '--file', van));
    const again = await file('again.yaml', asks('The driver and the pay', 'What do we pay the driver?', 'Wages'));
    const said = await ran('fx-heron', 'agenda', 'add', '--file', again);
    const second = itemIn(said);
    expect(second).not.toBe(first);
    expect(said).toContain(`${first} «Pay of the driver»`);
    expect(said).toContain(`fy agenda merge ${second} --into <its number> --same --why "<reason>"`);
  });
});

describe('a question the owner answered or put away', () => {
  it('asked again by its ferret: stopped after "Not needed", not when it went with its stopped ferret; the next step goes on, and hears that the old answer is not for it', async () => {
    // The words a new topic is compared by are its own each time, so only the question is the same.
    const words = (title: string, topic: string) =>
      asks(title, `About: ${topic}?`, topic).replace('The shop has none now.', `${topic} it is, and no more.`);
    const add = async (name: string, title: string, topic: string) =>
      await daemon.fy('fx-cedar', ['agenda', 'add', '--file', await file(`${name}.yaml`, words(title, topic))]);
    const oven = itemIn((await add('oven', 'Buy the second oven?', 'Oven')).out);
    const cleared = await daemon.call('POST', '/v1/agenda/clear-agents', { ferret: 'fx-cedar', dryRun: false });
    expect(cleared.status).toBe(200);
    const again = await add('oven-again', 'Buy the second oven?', 'Baking');
    expect([again.code, again.err]).toEqual([0, '']);
    expect(again.out).not.toContain('looks like');

    const second = itemIn(again.out);
    expect(second).not.toBe(oven);
    await ran('owner', 'agenda', 'dismiss', second, '--session', 'fx-cedar');
    const stopped = await add('oven-third', 'Buy the second oven?', 'Baking');
    expect(stopped.code).not.toBe(0);
    expect(stopped.err + stopped.out).toContain(
      `The owner put ^${second} «Buy the second oven?» away as not needed: fy agenda show ${second}. If yours is another question: add it with --new.`,
    );

    // The same title over other words is another question.
    const heat = await add('oven-heat', 'Buy the second oven?', 'Heat');
    expect([heat.code, heat.err]).toEqual([0, '']);

    const next = await add('oven-next', 'Buy the second oven used, for half the price?', 'Used things');
    expect([next.code, next.err]).toEqual([0, '']);
    expect(next.out).toContain(
      `${itemIn(next.out)} looks like ^${second} «Buy the second oven?», which the owner put away as not needed on `,
    );
    // The same words of another ferret are its own question.
    const other = await file('oven-other.yaml', words('Buy the second oven?', 'Heat'));
    expect(await ran('fx-heron', 'agenda', 'add', '--file', other)).not.toContain('looks like');
  });
});

describe('an item of another ferret', () => {
  it('takes no question of a ferret that is not above or below it, and is neither joined nor closed by one', async () => {
    const roof = await file('roof.yaml', asks('Paint of the roof', 'Which paint goes on the roof?'));
    const theirs = itemIn(await ran('fx-gale', 'agenda', 'add', '--file', roof));
    const tin = await file('tin.yaml', asks('Lamp over the counter', 'Which lamp hangs over the counter?', 'Lamps'));
    const why = ['--reason', 'one answer for both'];
    // There is no such option: whatever is said, nothing is made and nothing is joined.
    await refused('fx-heron', 'agenda', 'add', '--file', tin, '--same-as', theirs, ...why);

    const mine = itemIn(await ran('fx-heron', 'agenda', 'add', '--file', tin));
    const merge = ['agenda', 'merge'];
    const joined = await refused('fx-heron', ...merge, mine, '--into', theirs, '--same', '--why', 'one for both');
    expect(joined).toContain(BELONGS);
    await refused('fx-heron', ...merge, mine, '--into', theirs, '--why', 'one for both');
    await refused('fx-heron', ...merge, theirs, '--into', mine, '--why', 'one for both');
    await refused('fx-heron', 'agenda', 'done', theirs, '--result', 'It is painted.');
    await refused('fx-heron', 'agenda', 'dismiss', theirs);
  });

  it('is joined with one of another ferret by the owner alone, who may still do it', async () => {
    const boat = await file('boat.yaml', asks('Name of the boat', 'How do we name the boat?'));
    const theirs = itemIn(await ran('fx-gale', 'agenda', 'add', '--file', boat));
    const flag = await file(
      'flag.yaml',
      asks('Flag', 'What stands on the flag?', 'Colours and signs of the rowing club'),
    );
    const mine = itemIn(await ran('fx-heron', 'agenda', 'add', '--file', flag));
    await ran('owner', 'agenda', 'merge', mine, '--into', theirs, '--same', '--why', 'both want the name');
    expect([stateOf(theirs), stateOf(mine) === 'open']).toEqual(['open', false]);
  });
});

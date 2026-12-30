import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * ONE THING ASKED BY TWO FERRETS IN OTHER WORDS, end to end and offline, with the REAL `fy` against a REAL `fyd`: the second is shown the first one's
 * question under the line that says its own was made, joins it with the very line it was given, and one answer of the owner reaches both.
 */
setDefaultTimeout(180_000);

const HARBOUR = '44444444-4444-4444-8444-444444444444';
const BAKERY = '22222222-2222-4222-8222-222222222222';

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'fx-gale', mode: 'auto', project: HARBOUR },
      { id: 'fx-heron', mode: 'auto', project: HARBOUR },
      { id: 'fx-cedar', mode: 'auto', project: BAKERY },
    ],
    {},
    { workOn: true },
  );
  scratch = await mkdtemp(join(tmpdir(), 'fy-same-question-'));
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
/** Who is sent a message that holds these words. */
const sentTo = (words: string): string[] =>
  stored<{ payload: string }>("SELECT payload FROM outbox WHERE kind = 'deliver'")
    .map(each => JSON.parse(each.payload) as { ferret: string; text: string })
    .filter(each => each.text.includes(words))
    .map(each => each.ferret)
    .sort();
/** All that stands open: the items and the topics, so that neither a double nor an empty topic slips in. */
const allOpen = (): number[] =>
  stored<{ id: number }>("SELECT id FROM asks WHERE state = 'open' ORDER BY id").map(each => each.id);

/** The printed line is all it takes to join (the number put in, and a reason); one answer of the owner then goes to both. */
const joinedAndAnswered = async (line: string | undefined, theirs: string, words: string): Promise<void> => {
  const join = /Then: fy (agenda merge .+? --why) "<reason>"/u.exec(line ?? '')?.[1] ?? '';
  await ran('fx-heron', ...join.replace('<its number>', theirs).split(' '), 'one answer settles both');
  await answered(theirs, words);
};
/** The owner answers `theirs`: the ferret that raised it hears that, and so does the one whose question stands with it. */
const answered = async (theirs: string, words: string, heard = ['fx-gale', 'fx-heron']): Promise<void> => {
  const { etag } = JSON.parse((await daemon.call('GET', `/v1/agendas/${theirs}`)).text) as { etag: string };
  const given = await daemon.call(
    'POST',
    `/v1/agendas/${theirs}/answer`,
    { etag, reply: { type: 'choice', choice: 'first', text: words } },
    { 'x-fy-request-id': crypto.randomUUID() },
  );
  expect([given.status, given.status === 200 ? '' : given.text]).toEqual([200, '']);
  expect(sentTo(words)).toEqual(heard);
};
const asks = (title: string, words: string, topic = title): string =>
  `type: choice\nnewTopic: ${topic}\ntitle: ${title}\noverview:\n  - { label: Context, text: "The shop has none now." }\nnow: "> ${words}\\n\\nThe shop has none now. We looked at two of them last week, and both are kept for us until Friday.\\n\\nPick one of the two, then I order it."\ntabs: not-needed\noptions:\n  - { label: First }\n  - { label: Second }\nrecommended: First\nwhy: It is cheap.\nafter: I order it.\n`;

describe('an item that was made', () => {
  it('is told of what the other ferrets of the project have open, under its own line, joins one with the line it was given, and hears the answer to it; one of another project is told of nothing', async () => {
    const van = await file(
      'van.yaml',
      asks('Pay of the driver', 'What does a driver earn who brings fruit to customers?'),
    );
    const theirs = itemIn(await ran('fx-gale', 'agenda', 'add', '--file', van));

    const wheels = await file(
      'wheels.yaml',
      asks('Van and wheels', 'Bring fruit to customers with a van, what does it cost?'),
    );
    const said = (await ran('fx-heron', 'agenda', 'add', '--file', wheels)).trimEnd().split('\n');
    const mine = itemIn(said[0] ?? '');
    expect(said[0]).toContain(`item ${mine} created`);
    expect(said[1]).toMatch(/^Open with the owner from other ferrets of your project \(\d+\), the likeliest first:$/u);
    expect(said[2]).toBe(
      `${theirs} «Pay of the driver» (fx-gale): "What does a driver earn who brings fruit to customers?"`,
    );
    expect(said.at(-1)).toContain(`fy agenda merge ${mine} --into <its number> --same`);

    const told = await file(
      'told.yaml',
      asks('Bell at the door', 'Is there a bell?').replace('newTopic: Bell at the door', 'newTopic: Entrance'),
    );
    expect(await ran('fx-cedar', 'agenda', 'add', '--file', told)).not.toContain('Open with the owner');

    await joinedAndAnswered(said.at(-1), theirs, 'the one with the green van');
  });

  it('stopped for one like it of another ferret, it runs the one command of the refusal: the owner has one question, and both hear the answer', async () => {
    const room = await file('room.yaml', asks('Rent of the cold room', 'What is the rent of the cold room?'));
    const theirs = itemIn(await ran('fx-gale', 'agenda', 'add', '--file', room));
    const made = await ran(
      'owner',
      'task',
      'new',
      'Cold room',
      '--kind',
      'feature',
      '--ask',
      'Find a cold room.',
      '--ask-source',
      'chat',
      '--assignee',
      'fx-heron',
      '--json',
    );
    const task = (JSON.parse(made) as { task: { id: string } }).task.id;
    const like = await file(
      'like.yaml',
      `${asks('Cold room rent', 'Find out what the cold room takes a month.', 'Storage')}links: { tasks: [${task}] }\n`,
    );
    /** What the owner still has to answer about the task, and what its ferret says it asked. */
    const waits = async () =>
      (
        JSON.parse(await ran('owner', 'task', 'show', task, '--json')) as { task: { openAsks: { ferret: string }[] } }
      ).task.openAsks.map(ask => ask.ferret);
    const page = async () => await ran('fx-heron', 'agenda', 'all');
    const before = allOpen();
    const stopped = await daemon.fy('fx-heron', ['agenda', 'add', '--file', like]);
    expect(stopped.code).not.toBe(0);
    // Just as it is printed, with the file and a reason put in.
    const command = /The same question\? fy (.+? --reason) "<why>"/u.exec(stopped.err + stopped.out)?.[1] ?? '';
    expect(command).toBe(`agenda add --file <the same file> --same-as ${theirs} --reason`);
    const [head = '', tail = ''] = command.split('<the same file>');
    const words = (text: string): string[] => text.split(' ').filter(word => word !== '');
    await ran('fx-heron', ...words(head), like, ...words(tail), 'both ask what it costs');
    expect(allOpen()).toEqual(before);
    const read = (await daemon.call('GET', `/v1/agendas/${theirs}`)).text;
    expect(read).toContain('Find out what the cold room takes a month.');
    expect(read).not.toContain('Why this is a new item');
    // Closed on its own, yet asked: the task has a question open, and the ferret's own page names it.
    expect(await waits()).toEqual(['fx-heron']);
    expect(await page()).toContain(`«Cold room rent» stands with ${theirs} of `);
    await answered(theirs, 'ask for the winter price');
    expect(await waits()).toEqual([]);
    expect(await page()).not.toContain('stands with');
  });

  it('what a ferret found goes to the question of another that needs it: the owner has one item, and its ferret hears that they did not say whether they read it', async () => {
    const till = await file('till.yaml', asks('Till for the shop', 'Which till fits the shop?', 'Buying list'));
    const theirs = itemIn(await ran('fx-gale', 'agenda', 'add', '--file', till));
    const found = await file(
      'tills.yaml',
      'type: got-it\nnewTopic: Counter\ntitle: Tills for the shop\noverview:\n  - { label: Context, text: "Three tills fit the counter." }\nnow: "> Find a till for the shop.\\n\\nThree of them fit the counter, and all three print."\ntabs: not-needed\nafter: Tell me your town and I can work out a cost per order.\n',
    );
    const before = allOpen();
    const stopped = await daemon.fy('fx-heron', ['agenda', 'add', '--file', found]);
    const command = /needs it to answer there\? fy (.+? --reason) "<why>"/u.exec(stopped.err + stopped.out)?.[1] ?? '';
    expect(command).toBe(`agenda add --file <the same file> --same-as ${theirs} --reason`);
    await ran(
      'fx-heron',
      'agenda',
      'add',
      '--file',
      found,
      '--same-as',
      theirs,
      '--reason',
      'it needs the three tills',
    );
    expect(allOpen()).toEqual(before);
    expect((await daemon.call('GET', `/v1/agendas/${theirs}`)).text).toContain('Three of them fit the counter');
    await answered(theirs, 'the small one');
    expect(sentTo('nobody knows whether they read it')).toEqual(['fx-heron']);
  });

  it('the owner puts away all a ferret has, its joined question too: the answer on the other one is told to that ferret alone and starts nobody', async () => {
    const roof = await file('roof.yaml', asks('Paint of the roof', 'Which paint goes on the roof?'));
    const theirs = itemIn(await ran('fx-gale', 'agenda', 'add', '--file', roof));
    const like = await file('tin.yaml', asks('Tin on top', 'What do we paint the tin with?', 'Tin'));
    const both = ['--same-as', theirs, '--reason', 'one paint for both'];
    await ran('fx-heron', 'agenda', 'add', '--file', like, ...both);
    const clear = async (dryRun: boolean) => {
      const said = await daemon.call('POST', '/v1/agenda/clear-agents', { ferret: 'fx-heron', dryRun });
      expect([said.status, said.status === 200 ? '' : said.text]).toEqual([200, '']);
      return (JSON.parse(said.text) as { cleared: number }).cleared;
    };
    const counted = await clear(true);
    expect(
      stored<{ id: number }>(
        `SELECT id FROM asks WHERE state = 'open' AND kind = 'agenda' AND from_ferret = 'fx-heron'`,
      ),
    ).toHaveLength(counted - 1);
    expect(await clear(false)).toBe(counted);
    await answered(theirs, 'the grey one', ['fx-gale']);
  });

  it('stopped for one like it that is another question, it goes on with --new and is told of that very one first', async () => {
    const crates = await file('crates.yaml', asks('Colour of the crates', 'Which colour do the crates get?'));
    const theirs = itemIn(await ran('fx-gale', 'agenda', 'add', '--file', crates));
    const like = await file('lids.yaml', asks('Colour of the crates lids', 'Which colour do the lids get?', 'Lids'));
    const stopped = await daemon.fy('fx-heron', ['agenda', 'add', '--file', like]);
    expect(stopped.err + stopped.out).toContain(
      'Another question? Add the item file again with --new --reason "<why>".',
    );
    const said = await ran(
      'fx-heron',
      'agenda',
      'add',
      '--file',
      like,
      '--new',
      '--reason',
      'the lids are bought apart',
    );
    expect(said.split('\n')[2]).toStartWith(`${theirs} «Colour of the crates» (fx-gale)`);
  });
});

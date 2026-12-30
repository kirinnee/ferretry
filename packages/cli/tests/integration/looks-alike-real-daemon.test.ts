import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A SECOND ONE FOR ONE THING IS TOLD ONCE, end to end and offline: a made-up ferret makes an item, a topic and a task that look like open ones,
 * in other words, with the REAL `fy` against a REAL `fyd`. Each is refused once with the names of the like ones, and the same command with the
 * reason goes through.
 */
setDefaultTimeout(180_000);

const ORCHARD = '11111111-1111-4111-8111-111111111111';
const CELLAR = '33333333-3333-4333-8333-333333333333';
const BAKERY = '22222222-2222-4222-8222-222222222222';
const HARBOUR = '44444444-4444-4444-8444-444444444444';

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'fx-lead', mode: 'auto' },
      { id: 'fx-other', mode: 'auto' },
      { id: 'fx-dune', mode: 'auto', project: CELLAR },
      { id: 'fx-elm', mode: 'auto', project: CELLAR },
      { id: 'fx-amber', mode: 'auto', project: ORCHARD },
      { id: 'fx-birch', mode: 'auto', project: ORCHARD },
      { id: 'fx-cedar', mode: 'auto', project: BAKERY },
      { id: 'fx-gale', mode: 'auto', project: HARBOUR },
      { id: 'fx-heron', mode: 'auto', project: HARBOUR },
    ],
    {},
    { workOn: true },
  );
  scratch = await mkdtemp(join(tmpdir(), 'fy-looks-alike-'));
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
/** What the ferret reads when the command is refused. */
const refused = async (who: string, ...args: string[]): Promise<string> => {
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code === 0]).toEqual([args.join(' '), false]);
  return done.err + done.out;
};
const idIn = (out: string, letter: 'A' | 'T' | 'F'): string => {
  const id = new RegExp(`\\b(${letter}[1-9][0-9]*)\\b`, 'u').exec(out)?.[1];
  if (id === undefined) throw new Error(`no id in: ${out}`);
  return id;
};
const topicFile = (title: string, premise: string): string =>
  `title: ${title}\npremise: ${premise}\ncontext: The old one fell in a storm.\ntabs:\n  - { id: status, title: Status, type: status, body: "Not begun." }\n`;
const itemFile = (topic: string, title: string, context: string): string =>
  `type: got-it\ntopic: ${topic}\ntitle: ${title}\noverview:\n  - { label: Context, text: "${context}" }\nnow: "It is measured."\ntabs: not-needed\nafter: Nothing more.\n`;
/** Who is sent a message that holds these words. */
const sentTo = (words: string): string[] => {
  const db = new Database(join(daemon.home, 'state/asks/asks.sqlite'), { readonly: true });
  try {
    return db
      .query<{ payload: string }, []>("SELECT payload FROM outbox WHERE kind = 'deliver'")
      .all()
      .map(each => JSON.parse(each.payload) as { ferret: string; text: string })
      .filter(each => each.text.includes(words))
      .map(each => each.ferret)
      .sort();
  } finally {
    db.close();
  }
};
const REASON = ['--new', '--reason', 'this is the fence of the field'];

describe('a second one for the same thing is told once, and made with its reason', () => {
  it('a topic: the own like one with the command that writes into it, and another ferret’s with who to tell', async () => {
    const posts = await file('posts.yaml', topicFile('Garden fence posts', 'Which wood do we buy for the posts?'));
    const wood = await file('wood.yaml', topicFile('New wood for the garden fence', 'The boards are rotten.'));
    const first = idIn(await ran('fx-dune', 'topic', 'new', '--file', posts), 'T');

    const own = await refused('fx-dune', 'topic', 'new', '--file', wood);
    expect(own).toContain(`#${first} «Garden fence posts»`);
    expect(own).toContain('Which wood do we buy for the posts?');
    expect(own).toContain(`fy topic put ${first} --file f`);

    const theirs = await refused('fx-elm', 'topic', 'new', '--file', wood);
    expect(theirs).toContain(`#${first} «Garden fence posts»`);
    expect(theirs).toContain('fy send fx-dune');
    expect(theirs).toContain(`your items may stand on it: \`topic: ${first}\``);
    expect(theirs).not.toContain('topic put');

    const made = idIn(await ran('fx-elm', 'topic', 'new', '--file', wood, ...REASON), 'T');
    expect(made).not.toBe(first);

    // Two are alike now: both are named, the own one first.
    const both = await refused('fx-elm', 'topic', 'new', '--file', posts);
    expect(both.indexOf(`1. #${made} `)).toBeGreaterThan(-1);
    expect(both.indexOf(`2. #${first} `)).toBeGreaterThan(both.indexOf(`1. #${made} `));
  });

  it('an item: the open one in other words is named with the command that rewrites it', async () => {
    const shed = await file('shed.yaml', topicFile('Shed', 'It is old.'));
    const topic = idIn(await ran('fx-lead', 'topic', 'new', '--file', shed), 'T');
    const roof = await file('roof.yaml', itemFile(topic, 'The shed roof leaks', 'Two slates of the shed are gone.'));
    const slates = await file('slates.yaml', itemFile(topic, 'Slates for the leaking roof', 'They cost 90.'));
    const first = idIn(await ran('fx-lead', 'agenda', 'add', '--file', roof), 'A');

    const said = await refused('fx-lead', 'agenda', 'add', '--file', slates);
    expect(said).toContain(`^${first} «The shed roof leaks»`);
    expect(said).toContain(`fy agenda put ${first} --file f`);
    expect(await ran('fx-lead', 'agenda', 'all')).not.toContain('Slates for the leaking roof');

    await ran('fx-lead', 'agenda', 'add', '--file', slates, '--new', '--reason', 'these are for the house');
    expect(await ran('fx-lead', 'agenda', 'all')).toContain('Slates for the leaking roof');
  });

  it('a task: the open one is named with the command that adds to it, another ferret’s with who to tell; the reason stands in its story', async () => {
    // The ferrets' work has no project here, and that board starts off.
    await ran('owner', 'board', 'on', '--project', 'unfiled');
    const triage = ['task', 'triage', '--new', '--kind', 'discovery', '--size', 'small', '--risk', 'low'];
    const gate = [...triage, '--title', 'Paint Garden Gate', '--ask', 'paint the garden gate green'];
    const green = [...triage, '--title', 'Green Gate', '--ask', 'the gate of the garden in green paint please'];
    const first = idIn(await ran('fx-lead', ...gate), 'F');

    const own = await refused('fx-lead', ...green);
    expect(own).toContain(`1. &${first} «Paint Garden Gate» (yours, open): paint the garden gate green`);
    expect(own).toContain(`fy task clarify ${first} "<the new words>" --source "the owner's message"`);
    // The command it names is one the board takes.
    await ran('fx-lead', 'task', 'clarify', first, 'in green please', '--source', "the owner's message");

    const theirs = await refused('fx-other', ...green);
    expect(theirs).toContain(`1. &${first} «Paint Garden Gate» (fx-lead's, open)`);
    expect(theirs).toContain('fy send fx-lead');
    expect(theirs).not.toContain('task clarify');
    expect(await ran('fx-lead', 'board', '--query', 'gate')).not.toContain('Green Gate');

    const why = ['--another', 'that one is the gate of the field'];
    const made = idIn(await ran('fx-other', ...green, ...why), 'F');
    expect(made).not.toBe(first);
    const events = await daemon.call('GET', `/v1/board/tasks/${made}`);
    expect(events.text).toContain('Why this is a new task: that one is the gate of the field');
  });
});

describe('what other ferrets of the project have open', () => {
  it('stands on one line near the top of the page, for the ferrets of that project alone', async () => {
    const shop = await file('shop.yaml', topicFile('Second shop', 'Where does it open?'));
    const id = idIn(await ran('fx-amber', 'topic', 'new', '--file', shop), 'T');
    const page = (await ran('fx-birch', 'agenda', 'all')).split('\n');
    const at = page.indexOf(
      `Other ferrets have 1 open topic here (titles only; your item may go on one that fits): ${id} «Second shop» (all: fy topic ls)`,
    );
    expect(at).toBeGreaterThan(0);
    // The page is often read by its first lines alone.
    expect(at).toBeLessThan(12);
    for (const who of ['fx-amber', 'fx-cedar']) expect(await ran(who, 'agenda', 'all')).not.toContain('Other ferrets');
  });

  it('an item like one on another ferret’s topic is told of once, and goes through with its reason', async () => {
    const shop = idIn(await ran('fx-amber', 'topic', 'ls'), 'T');
    const till = await file('till.yaml', itemFile(shop, 'Till for the second shop', 'It has none yet.'));
    const first = idIn(await ran('fx-amber', 'agenda', 'add', '--file', till), 'A');
    const small = await file('small.yaml', topicFile('Small questions', 'What fits nowhere else.'));
    const mine = idIn(await ran('fx-birch', 'topic', 'new', '--file', small), 'T');
    const like = await file('like.yaml', itemFile(mine, 'Which till does the second shop get?', 'We need one.'));
    const said = await refused('fx-birch', 'agenda', 'add', '--file', like);
    expect(said).toContain(`^${first} «Till for the second shop»`);
    expect(said).toContain('fy send fx-amber');
    await ran('fx-birch', 'agenda', 'add', '--file', like, '--new', '--reason', 'this is about its price');
  });
});

describe('an item that was made', () => {
  it('is told of what the other ferrets of the project have open, under its own line, joins one with the line it was given, and hears the answer to it; one of another project and --new are told of nothing', async () => {
    const asks = (title: string, words: string): string =>
      `type: choice\nnewTopic: ${title}\ntitle: ${title}\noverview:\n  - { label: Context, text: "The shop has none now." }\nnow: "> ${words}\\n\\nThe shop has none now. We looked at two of them last week, and both are kept for us until Friday.\\n\\nPick one of the two, then I order it."\ntabs: not-needed\noptions:\n  - { label: First }\n  - { label: Second }\nrecommended: First\nwhy: It is cheap.\nafter: I order it.\n`;
    const van = await file(
      'van.yaml',
      asks('Pay of the driver', 'What does a driver earn who brings fruit to customers?'),
    );
    const theirs = idIn(await ran('fx-gale', 'agenda', 'add', '--file', van), 'A');

    const wheels = await file(
      'wheels.yaml',
      asks('Van and wheels', 'Bring fruit to customers with a van, what does it cost?'),
    );
    const said = (await ran('fx-heron', 'agenda', 'add', '--file', wheels)).trimEnd().split('\n');
    const mine = idIn(said[0] ?? '', 'A');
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
    expect(
      await ran('fx-heron', 'agenda', 'add', '--file', told, '--new', '--reason', 'it is the back door'),
    ).not.toContain('Open with the owner');

    // The printed line is all it takes: the number put in, and a reason.
    const line = /Then: fy (agenda merge .+? --why) "<reason>"/u.exec(said.at(-1) ?? '')?.[1] ?? '';
    await ran('fx-heron', ...line.replace('<its number>', theirs).split(' '), 'one answer settles both');
    const { etag } = JSON.parse((await daemon.call('GET', `/v1/agendas/${theirs}`)).text) as { etag: string };
    const answered = await daemon.call(
      'POST',
      `/v1/agendas/${theirs}/answer`,
      { etag, reply: { type: 'choice', choice: 'first', text: 'the one with the green van' } },
      { 'x-fy-request-id': 'driver-1' },
    );
    expect([answered.status, answered.status === 200 ? '' : answered.text]).toEqual([200, '']);
    expect(sentTo('the one with the green van')).toEqual(['fx-gale', 'fx-heron']);
  });
});

describe('an item on the topic of another ferret of the project', () => {
  it('goes there by the words of the refusal, its answer goes to its ferret alone, and the lead reads whose it is', async () => {
    const shop = (await ran('fx-birch', 'topic', 'ls')).match(/#(T\d+) {2}Second shop/u)?.[1] as string;
    const asks = (topic: string): string =>
      `type: choice\n${topic}\ntitle: Which awning for the shop front\noverview:\n  - { label: Context, text: "The second shop opens in May and has no awning." }\nnow: "The second shop opens in May, and its front has no awning yet. We looked at three of them last week, and one was too dear. Two are left, and the shop keeps both for us until Friday.\\n\\nPick one of the two, then I order it."\ntabs: not-needed\noptions:\n  - { label: Striped }\n  - { label: Plain }\nrecommended: Striped\nwhy: It is seen from afar.\nafter: I order it.\n`;
    const own = await file('own.yaml', asks('newTopic: The second shop'));
    const said = await refused('fx-birch', 'agenda', 'add', '--file', own);
    expect(said).toContain(`put the item on it: \`topic: ${shop}\` instead of \`newTopic:\``);

    const there = await file('there.yaml', asks(`topic: ${shop}`));
    const id = idIn(await ran('fx-birch', 'agenda', 'add', '--file', there), 'A');
    const others = await file('others.yaml', asks(`topic: ${shop}`).replace('Which awning', 'What lamp'));
    const elsewhere = await refused('fx-cedar', 'agenda', 'add', '--file', others);
    expect(elsewhere).toContain(`#${shop} is no topic of a ferret of your project`);
    expect(elsewhere).toContain('`newTopic: "<its title>"` instead of `topic:`');

    // The lead's lists say whose it is, and its page that it has nothing to do.
    expect(await ran('fx-amber', 'topic', 'items', shop)).toMatch(
      new RegExp(`${id} .*· fx-birch's, not the lead's`, 'u'),
    );
    expect(await ran('fx-amber', 'agenda', 'all')).toContain(`${id}  fx-birch's, nothing for you to do`);
    expect(await ran('fx-birch', 'agenda', 'all')).toMatch(new RegExp(`${id} .*· on ${shop}`, 'u'));

    // The lead cannot put its topic away over that question; the refusal names it.
    const kept = await refused('fx-amber', 'topic', 'close', shop, '--why', 'the shop is ready');
    expect(kept).toContain(id);

    const answered = await daemon.call(
      'POST',
      `/v1/agendas/${id}/answer`,
      { etag: `${id}.v1`, reply: { type: 'choice', choice: 'striped' } },
      { 'x-fy-request-id': 'awning-1' },
    );
    expect([answered.status, answered.status === 200 ? '' : answered.text]).toEqual([200, '']);
    expect(await ran('fx-birch', 'agenda', 'all')).toMatch(new RegExp(`${id} .*his answer: .*striped`, 'iu'));
    const page = await ran('fx-amber', 'agenda', 'all');
    expect(page).not.toContain(id);
    expect(page).not.toContain('your turn');
  });
});

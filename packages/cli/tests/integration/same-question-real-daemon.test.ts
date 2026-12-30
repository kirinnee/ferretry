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

/** The printed line is all it takes to join (the number put in, and a reason); one answer of the owner then goes to both. */
const joinedAndAnswered = async (line: string | undefined, theirs: string, words: string): Promise<void> => {
  const join = /Then: fy (agenda merge .+? --why) "<reason>"/u.exec(line ?? '')?.[1] ?? '';
  await ran('fx-heron', ...join.replace('<its number>', theirs).split(' '), 'one answer settles both');
  const { etag } = JSON.parse((await daemon.call('GET', `/v1/agendas/${theirs}`)).text) as { etag: string };
  const answered = await daemon.call(
    'POST',
    `/v1/agendas/${theirs}/answer`,
    { etag, reply: { type: 'choice', choice: 'first', text: words } },
    { 'x-fy-request-id': crypto.randomUUID() },
  );
  expect([answered.status, answered.status === 200 ? '' : answered.text]).toEqual([200, '']);
  expect(sentTo(words)).toEqual(['fx-gale', 'fx-heron']);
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

  it('stopped for one like it of another ferret, it goes on as the refusal says, reads that very one first and joins it', async () => {
    const room = await file('room.yaml', asks('Rent of the cold room', 'What is the rent of the cold room?'));
    const theirs = itemIn(await ran('fx-gale', 'agenda', 'add', '--file', room));
    const like = await file(
      'like.yaml',
      asks('Cold room rent', 'Find out what the cold room takes a month.', 'Storage'),
    );
    const stopped = await daemon.fy('fx-heron', ['agenda', 'add', '--file', like]);
    expect([stopped.code === 0, stopped.err + stopped.out]).toEqual([
      false,
      expect.stringContaining(`with --new --reason "the same as ${theirs}"`),
    ]);
    const said = (await ran('fx-heron', 'agenda', 'add', '--file', like, '--new', '--reason', `the same as ${theirs}`))
      .trimEnd()
      .split('\n');
    expect(said[2]).toStartWith(`${theirs} «Rent of the cold room» (fx-gale)`);
    await joinedAndAnswered(said.at(-1), theirs, 'ask for the winter price');
    // The owner reads the other question there, never the words with which it got past the refusal.
    const page = (await daemon.call('GET', `/v1/agendas/${theirs}`)).text;
    expect(page).toContain('Find out what the cold room takes a month.');
    expect(page).not.toContain('Why this is a new item');
  });
});

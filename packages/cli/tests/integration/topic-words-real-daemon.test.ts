import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE WORDS OF THE ASKS INSTRUCTION ARE TRUE, end to end and offline: a made-up ferret reads `plugins/agenda/instructions/agenda.md`, `topics.md`, `agenda-topics.md`
 * and does what it says with the REAL `fy` against a REAL `fyd`: makes a topic, raises a choice and a to-do from the shapes
 * the text names (`fy agenda add --file`), reads them again with `fy agenda all`, rewrites one whole with `fy agenda put`
 * (the refusal of a rewrite that names nothing says the command), takes his answer as the next round, and finishes with
 * `fy agenda done --result`, then an orders page on a topic, `add --new --reason` and `fy writing`. One more case: an item made the OLD way is read with `fy agenda show --yaml`, changed and put.
 */

setDefaultTimeout(180_000);

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'fx-lead', mode: 'auto' },
      { id: 'fx-other', mode: 'auto' },
    ],
    {},
    { workOn: true },
  );
  scratch = await mkdtemp(join(tmpdir(), 'fy-topic-words-'));
});
afterAll(async () => {
  await daemon?.dispose();
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

const TOPIC = `title: Release 6 plan
premise: We ship Release 6 in January.
context: Facts we need again next week.
tabs:
  - id: status
    title: Status
    type: status
    body: Planning.
`;

const OLD_CHOICE = (topic: string): string => `title: Pick the launch day
topic: ${topic}
premise: The launch day is open.
context: Two dates fit.
whereWeAre: Waiting for his pick.
rounds:
  - action:
      type: choice
      options:
        - { id: tuesday, label: Tuesday, detail: Quiet day. }
        - { id: thursday, label: Thursday, detail: Team is in. }
      recommended: tuesday
      why: Fewer people are out.
    after: I book the day he picks.
`;

const CHOICE = (topic: string): string => `type: choice
topic: ${topic}
title: Pick the post wood
overview:
  - {label: You wanted, text: "The posts decide how long the fence lasts."}
now: |
  The old fence fell in the storm. A new one is being built, and the posts come first.

  Two woods are in the shop.

  Pick one wood.
tabs: not-needed
options:
  - { label: Cedar, detail: Lasts longest. }
  - { label: Pine, detail: Cheaper. }
recommended: Cedar
why: It outlasts pine.
after: I order the posts.
`;

const GOT_IT = (topic: string): string => `type: got-it
topic: ${topic}
title: The fence plan is written
overview:
  - {label: You wanted, text: "The plan is on the topic."}
now: |
  It is done.
tabs: not-needed
after: Nothing; he can close it.
`;

const TODO = (topic: string): string => `type: todo
topic: ${topic}
title: Three jobs on the fence
overview:
  - {label: You wanted, text: "The fence needs three jobs."}
now: |
  The old fence fell in the storm. The new one is ready to be put up.

  The ground is dug.

  Tick them as you finish.
tabs: not-needed
steps:
  - { id: posts, text: Set the posts }
  - { id: rails, text: Fit the rails }
after: Then I paint it.
`;

const file = async (name: string, text: string): Promise<string> => {
  const path = join(scratch, name);
  await writeFile(path, text);
  return path;
};
const idOf = (out: string): string => /\b(A[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';
/** A topic as a command and a file name it: `T12` of `#T12`. */
const topicOf = (out: string): string => /#(T[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';

describe('the start text, with the real CLI and a real daemon', () => {
  it('does what the text says: topic, a choice and a to-do, agenda all, put, his answer, the next round, done --result', async () => {
    const transcript: string[] = [];
    const fy = async (actor: string, args: string[]) => {
      const ran = await daemon.fy(actor, args);
      transcript.push(
        `$ fy ${args.join(' ').replaceAll(scratch, '<dir>')}   (${actor === 'owner' ? 'owner' : 'ferret'})\n${(ran.out + ran.err).trimEnd()}`,
      );
      return ran;
    };
    const made = await fy('fx-lead', ['topic', 'new', '--file', await file('t.yaml', TOPIC)]);
    expect(made.code).toBe(0);
    const topic = topicOf(made.out);
    expect(topic).not.toBe('');
    const choice = await fy('fx-lead', ['agenda', 'add', '--file', await file('c.yaml', CHOICE(topic))]);
    expect([choice.code, choice.err]).toEqual([0, '']);
    const todo = await fy('fx-lead', ['agenda', 'add', '--file', await file('d.yaml', TODO(topic))]);
    expect([todo.code, todo.err]).toEqual([0, '']);
    const gotIt = await fy('fx-lead', ['agenda', 'add', '--file', await file('g.yaml', GOT_IT(topic))]);
    expect([gotIt.code, gotIt.err]).toEqual([0, '']);
    const [first, third] = [idOf(choice.out), idOf(gotIt.out)];
    // "An item goes only on a topic you made": another ferret is refused.
    const foreign = await fy('fx-other', ['agenda', 'add', '--file', await file('f.yaml', CHOICE(topic))]);
    expect(foreign.code).not.toBe(0);

    const all = await fy('fx-lead', ['agenda', 'all']);
    expect(all.code).toBe(0);
    expect(all.out).toContain('Pick the post wood');
    expect(all.out).toContain('Three jobs on the fence');

    // One thing, one item, always whole: rewrite it from show --yaml; a rewrite that names nothing unchanged is written and one line says the command.
    const shown = await fy('fx-lead', ['agenda', 'show', first, '--yaml']);
    expect(shown.code).toBe(0);
    const rewritten = shown.out.replace('Two woods are in the shop.', 'The shop has only two woods left.');
    expect(rewritten).not.toBe(shown.out);
    const bare = await fy('fx-lead', ['agenda', 'put', first, '--file', await file('c2.yaml', rewritten)]);
    expect(bare.code, bare.err).toBe(0);
    expect(bare.out + bare.err).toContain('--still-true');
    const shownAgain = await fy('fx-lead', ['agenda', 'show', first, '--yaml']);
    const rewrittenAgain = shownAgain.out.replace(
      'The shop has only two woods left.',
      'Only two woods are left in the shop.',
    );
    expect(rewrittenAgain).not.toBe(shownAgain.out);
    const put = await fy('fx-lead', [
      'agenda',
      'put',
      first,
      '--file',
      await file('c3.yaml', rewrittenAgain),
      '--still-true',
      'options,recommendation',
    ]);
    expect([put.code, put.err]).toEqual([0, '']);

    // His answer is the next round: the choice is answered, the ferret writes the Got it by the same put.
    const etag = /^etag: (\S+)/mu.exec((await fy('fx-lead', ['agenda', 'show', third, '--yaml'])).out)?.[1] ?? '';
    expect(etag).not.toBe('');
    const replied = await fy('owner', ['topic', 'agenda', 'answer', third, '--etag', etag, '--reply', 'got-it']);
    expect([replied.code, replied.err]).toEqual([0, '']);
    expect((await fy('fx-lead', ['agenda', 'all'])).out).toContain('1 Got it answered');

    // Work done: the answered Got it finishes with its result.
    const done = await fy('fx-lead', ['agenda', 'done', third, '--result', 'We ordered cedar.']);
    expect([done.code, done.err]).toEqual([0, '']);
    expect((await fy('fx-lead', ['agenda', 'show', third, '--yaml'])).out).toContain('We ordered cedar.');

    // Truly another question: `add --new --reason` (the same file door; the reason is shown on the item).
    const another = await fy('fx-lead', [
      'agenda',
      'add',
      '--file',
      await file('n.yaml', GOT_IT(topic).replace('The fence plan is written', 'The paint is ordered')),
      '--new',
      '--reason',
      'a different job on the same fence',
    ]);
    expect([another.code, another.err]).toEqual([0, '']);

    // What is not finished in this reply, and what holds from now on, stands on its topic in their exact words (here a page `orders`); only its state changes later.
    const shownTopic = await fy('fx-lead', ['topic', 'show', topic, '--yaml']);
    const document = Bun.YAML.parse(shownTopic.out) as { topic: { tabs: object[] } };
    const order = 'Always use metric in the reports.';
    document.topic.tabs.push({ id: 'orders', title: 'Orders', type: 'orders', body: `- "${order}" — open` });
    const written = await fy('fx-lead', [
      'topic',
      'put',
      topic,
      '--file',
      await file('t2.yaml', Bun.YAML.stringify(document)),
    ]);
    expect([written.code, written.err]).toEqual([0, '']);
    const reread = await fy('fx-lead', ['topic', 'show', topic, '--yaml']);
    const later = Bun.YAML.parse(reread.out) as { topic: { tabs: { id: string; body: string }[] } };
    const page = later.topic.tabs.find(tab => tab.id === 'orders');
    expect(page?.body).toContain(order);
    if (page !== undefined) page.body = page.body.replace('— open', '— done');
    const settled = await fy('fx-lead', [
      'topic',
      'put',
      topic,
      '--file',
      await file('t3.yaml', Bun.YAML.stringify(later)),
    ]);
    expect([settled.code, settled.err]).toEqual([0, '']);
    const settledTopic = await fy('fx-lead', ['topic', 'show', topic, '--yaml']);
    expect(settledTopic.out).toContain(order);
    expect(settledTopic.out).toContain('— done');

    // Everything the owner reads follows their writing prompt: `fy writing` prints it, and a ferret reads it again when told it changed.
    const writing = await fy('fx-lead', ['writing']);
    expect(writing.code, writing.err).toBe(0);
    expect(writing.out.trim()).not.toBe('');
    console.log(transcript.join('\n\n'));
  });

  it('an item made the old way: put is refused naming the parts and the command, and that command as printed writes it', async () => {
    const made = await daemon.fy('fx-lead', [
      'topic',
      'new',
      '--file',
      await file(
        't9.yaml',
        TOPIC.replace('Release 6 plan', 'Venue hunt').replace(
          'We ship Release 6 in January.',
          'We need a venue for the offsite.',
        ),
      ),
    ]);
    const topic = topicOf(made.out);
    const old = await daemon.fy('fx-lead', [
      'topic',
      'agenda',
      'new',
      '--file',
      await file('o.yaml', OLD_CHOICE(topic)),
    ]);
    expect([old.code, old.err]).toEqual([0, '']);
    const id = idOf(old.out);
    const shown = await daemon.fy('fx-lead', ['topic', 'agenda', 'show', id, '--yaml']);
    expect([shown.code, shown.err]).toEqual([0, '']);
    const changed = shown.out.replace('Waiting for his pick.', 'Still waiting; the venue is booked.');
    expect(changed).not.toBe(shown.out);
    const path = await file('o2.yaml', changed);
    const refused = await daemon.fy('fx-lead', ['topic', 'agenda', 'put', id, '--file', path]);
    const words = refused.out + refused.err;
    console.log(`old-way put refused: exit ${refused.code}\n${words}`);
    expect(refused.code).not.toBe(0);
    expect(words).toContain('Not written:');
    // The refusal prints the command: typed as it stands (its file in place of "--file f"), it writes the item.
    const printed = /`(fy agenda doc put [^\s`]+ --file f --still-true [^\s`]+)`/u.exec(words)?.[1] ?? '';
    expect(printed).not.toBe('');
    const again = await daemon.fy(
      'fx-lead',
      printed.replace('fy ', '').replace('--file f', `--file ${path}`).split(' '),
    );
    expect([again.code, again.err]).toEqual([0, '']);
    expect(again.out).toContain(`${id} written`);
  });

  it('tells a ferret with no topic of its own how to make one', async () => {
    const quiet = await bootRealDaemon([{ id: 'fx-new', mode: 'auto' }], {}, { workOn: true });
    try {
      const ran = await quiet.fy('fx-new', ['topic', 'ls']);
      expect(ran.code).toBe(0);
      expect(ran.out.trim()).toBe('Yours: none. (A topic is made with `fy topic new --file t.yaml`.)');
    } finally {
      await quiet.dispose();
    }
  });
});

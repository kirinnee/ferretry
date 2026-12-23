import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE WORDS OF THE ASKS INSTRUCTION ARE TRUE, end to end and offline: a made-up ferret reads "Make and rewrite a topic" in
 * `core/asks/instructions/asks.md` and does exactly that with the REAL `fy` against a REAL `fyd`. The files below are shaped
 * word for word from that section (`title, premise, context, tabs: [{id, title, type, body}]` for a topic; `title, topic,
 * premise, context, whereWeAre, rounds: [{action, after}]` for an item, a `choice` with `options: [{id, label, detail}]`,
 * `recommended` and `why`, or a `got-it`), so a key the text names that the schema does not know fails here.
 * Then `topic ls` inside the ferret says what is its own; `show --yaml` then `put` rewrites each whole.
 */

setDefaultTimeout(180_000);

const ASKS_RULE = join(import.meta.dir, '../../../core/asks/instructions/asks.md');

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon([
    { id: 'fx-lead', mode: 'auto' },
    { id: 'fx-other', mode: 'auto' },
  ]);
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

const CHOICE_ITEM = (topic: string): string => `title: Pick the launch day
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

const GOT_IT_ITEM = (topic: string): string => `title: Plan is written
topic: ${topic}
premise: The plan is on the topic.
context: Nothing to decide.
whereWeAre: Done.
rounds:
  - action: { type: got-it }
    after: Nothing; he can close it.
`;

const file = async (name: string, text: string): Promise<string> => {
  const path = join(scratch, name);
  await writeFile(path, text);
  return path;
};
const idOf = (out: string): string => /\b(A[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';

describe('the topic words, with the real CLI and a real daemon', () => {
  it('names the verbs and keys the section of the instruction promises', async () => {
    const rule = await readFile(ASKS_RULE, 'utf8');
    const section = rule.slice(rule.indexOf('## Make and rewrite a topic'), rule.indexOf('## Never stale'));
    for (const word of [
      'fy topic ls',
      'fy topic new --file t.yaml',
      'fy topic agenda new --file a.yaml',
      'fy agenda add',
      'fy topic show A12 --yaml > t.yaml',
      'fy topic put A12 --file t.yaml',
      'fy topic agenda show',
    ])
      expect(section).toContain(word);
  });

  it('makes a topic and two items from files shaped as the text says, lists them as the ferret’s own, and rewrites each whole', async () => {
    const transcript: string[] = [];
    const fy = async (actor: string, args: string[]) => {
      const ran = await daemon.fy(actor, args);
      transcript.push(
        `$ fy ${args.join(' ').replaceAll(scratch, '<dir>')}   (${actor === 'owner' ? 'owner' : 'ferret'})\n${(ran.out + ran.err).trimEnd()}`,
      );
      return ran;
    };

    // Someone else's topic, to be counted and never listed.
    const theirs = await fy('fx-other', [
      'topic',
      'new',
      '--file',
      await file('theirs.yaml', TOPIC.replace('Release 6', 'Their')),
    ]);
    expect(theirs.code).toBe(0);

    const made = await fy('fx-lead', ['topic', 'new', '--file', await file('t.yaml', TOPIC)]);
    expect(made.code).toBe(0);
    const topic = idOf(made.out);
    expect(topic).not.toBe('');

    const choice = await fy('fx-lead', ['topic', 'agenda', 'new', '--file', await file('a.yaml', CHOICE_ITEM(topic))]);
    expect(choice.code).toBe(0);
    const gotIt = await fy('fx-lead', ['topic', 'agenda', 'new', '--file', await file('b.yaml', GOT_IT_ITEM(topic))]);
    expect(gotIt.code).toBe(0);
    const [first, second] = [idOf(choice.out), idOf(gotIt.out)];

    // Inside the ferret: its own topic first, the open items under it, only a count for the other one.
    const listed = await fy('fx-lead', ['topic', 'ls']);
    expect(listed.code).toBe(0);
    expect(listed.out.trimEnd().split('\n')).toEqual([
      'Yours:',
      `${topic}  Release 6 plan`,
      expect.stringMatching(
        new RegExp(`^  (${first}  \\[choice\\]  Pick the launch day|${second}  \\[got-it\\]  Plan is written)$`, 'u'),
      ),
      expect.stringMatching(
        new RegExp(`^  (${first}  \\[choice\\]  Pick the launch day|${second}  \\[got-it\\]  Plan is written)$`, 'u'),
      ),
      '1 more topic by another ferret',
    ]);
    // The owner's terminal keeps today's output: every open topic, one line each.
    const owners = await fy('owner', ['topic', 'ls']);
    expect(owners.out.trimEnd().split('\n')).toHaveLength(2);
    expect(owners.out).not.toContain('Yours:');

    // News: show --yaml, rewrite ALL of it, put. The topic first.
    const shownTopic = await fy('fx-lead', ['topic', 'show', topic, '--yaml']);
    expect(shownTopic.code).toBe(0);
    const rewrittenTopic = shownTopic.out.replace('Planning.', 'Building now.');
    expect(rewrittenTopic).not.toBe(shownTopic.out);
    const putTopic = await fy('fx-lead', ['topic', 'put', topic, '--file', await file('t2.yaml', rewrittenTopic)]);
    expect(putTopic.code).toBe(0);
    expect(putTopic.out).toContain(`${topic} written`);
    expect((await fy('fx-lead', ['topic', 'show', topic])).out).toContain('Building now.');

    // The same for an item.
    const shownItem = await fy('fx-lead', ['topic', 'agenda', 'show', first, '--yaml']);
    expect(shownItem.code).toBe(0);
    const rewrittenItem = shownItem.out.replace('Waiting for his pick.', 'Still waiting; the venue is booked.');
    expect(rewrittenItem).not.toBe(shownItem.out);
    const putItem = await fy('fx-lead', [
      'topic',
      'agenda',
      'put',
      first,
      '--file',
      await file('a2.yaml', rewrittenItem),
    ]);
    expect(putItem.code).toBe(0);
    expect(putItem.out).toContain(`${first} written`);
    expect((await fy('fx-lead', ['topic', 'agenda', 'show', first])).out).toContain('the venue is booked');

    // Never a second topic on the same thing: the list still holds one of its own.
    expect((await fy('fx-lead', ['topic', 'ls'])).out.match(/^A[0-9]+ {2}/gmu)).toHaveLength(1);

    console.log(transcript.join('\n\n'));
  });

  it('tells a ferret with no topic of its own how to make one', async () => {
    const quiet = await bootRealDaemon([{ id: 'fx-new', mode: 'auto' }]);
    try {
      const ran = await quiet.fy('fx-new', ['topic', 'ls']);
      expect(ran.code).toBe(0);
      expect(ran.out.trim()).toBe('Yours: none yet. Make one with `fy topic new --file t.yaml`.');
    } finally {
      await quiet.dispose();
    }
  });
});

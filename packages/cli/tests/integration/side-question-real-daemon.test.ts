import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE SIDE-QUESTION RULE IS TRUE, end to end and offline: a question the owner asks beside the work ends as ONE item he can
 * acknowledge (the action Got it), a long answer sits in a tab of the topic, and the item says it in a sentence or two. The
 * commands below are the ones `core/asks/instructions/asks.md` ("A question he asks beside the work") names, run by the real `fy`
 * against a real `fyd` as a made-up ferret.
 */

setDefaultTimeout(180_000);

const ASKS_RULE = join(import.meta.dir, '../../../core/asks/instructions/asks.md');

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'sq-lead', mode: 'auto' }]);
  scratch = await mkdtemp(join(tmpdir(), 'fy-side-question-'));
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

const ITEM = (topic: string): string => `title: Why the launch is a Tuesday
topic: ${topic}
premise: He asked beside the work why Tuesday.
context: The long answer is on the topic, in the tab "Why Tuesday".
whereWeAre: Answered; nothing is waiting on him.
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

describe('a question beside the work, with the real CLI and a real daemon', () => {
  it('names the commands the section promises', async () => {
    const rule = await readFile(ASKS_RULE, 'utf8');
    const section = rule.slice(rule.indexOf('## A question he asks beside the work'), rule.indexOf('## Never stale'));
    expect(section.length).toBeGreaterThan(0);
    for (const word of [
      'Got it',
      'fy topic agenda put',
      'fy agenda answer',
      'fy topic agenda new',
      'fy topic put',
      'fy agenda add -k info',
      'page',
    ])
      expect(section).toContain(word);
  });

  it('ends as an item he can acknowledge, with the long part in a tab of the topic', async () => {
    const transcript: string[] = [];
    const fy = async (actor: string, args: string[]) => {
      const ran = await daemon.fy(actor, args);
      transcript.push(
        `$ fy ${args.join(' ').replaceAll(scratch, '<dir>')}   (${actor === 'owner' ? 'owner' : 'ferret'}, exit ${String(ran.code)})\n${(ran.out + ran.err).trimEnd().slice(0, 700)}`,
      );
      return ran;
    };

    const made = await fy('sq-lead', ['topic', 'new', '--file', await file('t.yaml', TOPIC)]);
    expect(made.code).toBe(0);
    const topic = idOf(made.out);

    // The long part: a tab of the topic, written whole (show --yaml, add the tab, put).
    const shown = await fy('sq-lead', ['topic', 'show', topic, '--yaml']);
    const document = Bun.YAML.parse(shown.out) as { topic: { tabs: object[] } };
    document.topic.tabs.push({
      id: 'why-tuesday',
      title: 'Why Tuesday',
      type: 'explainer',
      body: 'Fewer people are out on a Tuesday.\n\nThursday clashes with the offsite.\n\nA Tuesday leaves two days to fix what breaks.\n\nSo the launch is a Tuesday.',
    });
    const put = await fy('sq-lead', [
      'topic',
      'put',
      topic,
      '--file',
      await file('t2.yaml', Bun.YAML.stringify(document)),
    ]);
    expect(put.code).toBe(0);
    expect((await fy('sq-lead', ['topic', 'show', topic])).out).toContain('Why Tuesday');

    // The item with the action Got it, on the topic it belongs to.
    const item = await fy('sq-lead', ['topic', 'agenda', 'new', '--file', await file('a.yaml', ITEM(topic))]);
    expect(item.code).toBe(0);
    const id = idOf(item.out);
    const read = await fy('owner', ['topic', 'agenda', 'show', id]);
    expect(read.out).toContain('"got-it"');
    expect((await fy('sq-lead', ['topic', 'ls'])).out).toContain(`${id}  [got-it]`);

    // About an item with a topic (the rule's first line): `fy agenda answer` is refused for it, the answer goes in `topic agenda put`.
    const refused = await fy('sq-lead', ['agenda', 'answer', id, 'It is a Tuesday because fewer people are out.']);
    expect(refused.code).not.toBe(0);
    const itemYaml = await fy('sq-lead', ['topic', 'agenda', 'show', id, '--yaml']);
    const itemDocument = Bun.YAML.parse(itemYaml.out) as { agenda: { whereWeAre: string } };
    itemDocument.agenda.whereWeAre = 'Answered: Tuesday, because fewer people are out.';
    const answered = await fy('sq-lead', [
      'topic',
      'agenda',
      'put',
      id,
      '--file',
      await file('a2.yaml', Bun.YAML.stringify(itemDocument)),
    ]);
    expect(answered.code).toBe(0);
    expect((await fy('owner', ['topic', 'agenda', 'show', id])).out).toContain('Answered: Tuesday');

    // He can still answer the item afterwards: the owner acknowledges it and it leaves the list.
    const etag = /^etag: (\S+)/mu.exec((await fy('sq-lead', ['topic', 'agenda', 'show', id, '--yaml'])).out)?.[1] ?? '';
    const ack = await fy('owner', ['topic', 'agenda', 'answer', id, '--etag', etag, '--reply', 'got-it']);
    expect(ack.code).toBe(0);
    expect((await fy('sq-lead', ['topic', 'ls'])).out).not.toContain(`${id}  [got-it]`);

    // No topic to put it on: ONE `fy agenda add -k info` (Got it), still an item he can acknowledge.
    const loose = await fy('sq-lead', [
      'agenda',
      'add',
      '-k',
      'info',
      '--title',
      'Why a Tuesday',
      '--premise',
      'He asked beside the work why Tuesday.',
      '-c',
      'Fewer people are out.',
      'Tuesday, because fewer people are out.',
    ]);
    expect(loose.code).toBe(0);
    const looseId = idOf(loose.out);
    expect((await fy('sq-lead', ['agenda', 'ls'])).out).toContain('Tuesday, because fewer people are out.');
    // With no topic, `fy agenda answer` is the command, and it is accepted.
    const looseAnswer = await fy('sq-lead', ['agenda', 'answer', looseId, 'And Thursday clashes with the offsite.']);
    expect(looseAnswer.code).toBe(0);

    console.log(transcript.join('\n\n'));
  });
});

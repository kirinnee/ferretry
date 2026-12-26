import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE ONE-ITEM RULE IS TRUE, end to end and offline: a question the owner asks beside the work ends as ONE item they can
 * acknowledge (a Got it), a long answer sits on a page of the topic, and the item says it in a sentence or two. The commands below
 * are the ones `plugins/agenda/instructions/agenda.md` ("The owner reads only the agenda", "Items") names, run by the real `fy` against a real
 * `fyd` as a made-up ferret: `fy agenda add --file` (type: got-it, on its topic), `fy agenda show <id> --yaml` and
 * `fy agenda put <id> --file f --still-true …` with the answer in `where`. (No topic fits: the small-questions flow, `small-questions-real-daemon.test.ts`.)
 */

setDefaultTimeout(180_000);

const ASKS_RULE = join(import.meta.dir, '../../../plugins/agenda/instructions/agenda.md');

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'sq-lead', mode: 'auto' }], {}, { workOn: true });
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

const FIRST_WHERE = 'He asked beside the work why Tuesday, and fewer people are out on a Tuesday.';
const SECOND_WHERE = 'He asked about it, and Thursday clashes with the offsite.';
const THIRD_WHERE = 'He asked again, and a Tuesday leaves two days to fix what breaks.';

const GOT_IT = (topic: string): string => `type: got-it
topic: ${topic}
title: Why the launch is a Tuesday
about: He asked beside the work why the launch is a Tuesday.
where: ${FIRST_WHERE}
need: "Press Got it."
tabs: not-needed
after: Nothing; he can close it.
`;

const file = async (name: string, text: string): Promise<string> => {
  const path = join(scratch, name);
  await writeFile(path, text);
  return path;
};
const idOf = (out: string): string => /\b(A[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';
/** A topic as a command and a file name it: `T12` of `#T12`. */
const topicOf = (out: string): string => /#(T[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';

describe('a question beside the work, with the real CLI and a real daemon', () => {
  it('names the commands the section promises, and no command that is gone', async () => {
    const rule = await readFile(ASKS_RULE, 'utf8');
    const section = rule.slice(rule.indexOf('## The owner reads only the agenda'), rule.indexOf('### Items'));
    expect(section.length).toBeGreaterThan(0);
    for (const word of [
      'Split it into its wishes',
      '`fy agenda all`',
      '`fy agenda show <id> --yaml`',
      'Every such message ends on an item',
      'small answers to one message share ONE',
      'rewrite that one, never a second "noted" item beside it',
      'Only "thanks" or "ok" gets none',
    ])
      expect(section).toContain(word);
    for (const gone of ['patch', 'topic agenda new', 'topic agenda put', 'whereWeAre'])
      expect(section).not.toContain(gone);
    // The next step on an item they answered is the same `put` (Items), and a value they type into a form goes to its target.
    expect(rule).toContain('Ask anew on that same item (`put`), not beside it.');
  });

  it('ends as an item he can acknowledge, answered by put with the answer in where, the long part on a page of the topic', async () => {
    const transcript: string[] = [];
    const fy = async (actor: string, args: string[]) => {
      const ran = await daemon.fy(actor, args);
      transcript.push(
        `$ fy ${args.join(' ').replaceAll(scratch, '<dir>')}   (${actor === 'owner' ? 'owner' : 'ferret'}, exit ${String(ran.code)})\n${(ran.out + ran.err).trimEnd().slice(0, 700)}`,
      );
      return ran;
    };
    const etagOf = async (id: string): Promise<string> =>
      /^etag: (\S+)/mu.exec((await fy('sq-lead', ['agenda', 'show', id, '--yaml'])).out)?.[1] ?? '';

    const made = await fy('sq-lead', ['topic', 'new', '--file', await file('t.yaml', TOPIC)]);
    expect(made.code).toBe(0);
    const topic = topicOf(made.out);
    expect(topic).not.toBe('');

    // Over three sentences: the long part on a PAGE of the topic, written whole (show --yaml, add the page, put).
    const shown = await fy('sq-lead', ['topic', 'show', topic, '--yaml']);
    const document = Bun.YAML.parse(shown.out) as { topic: { tabs: object[] } };
    document.topic.tabs.push({
      id: 'why-tuesday',
      title: 'Why Tuesday',
      type: 'explainer',
      body: 'Fewer people are out on a Tuesday.\n\nThursday clashes with the offsite.\n\nA Tuesday leaves two days to fix what breaks.\n\nSo the launch is a Tuesday.',
    });
    const page = await fy('sq-lead', [
      'topic',
      'put',
      topic,
      '--file',
      await file('t2.yaml', Bun.YAML.stringify(document)),
    ]);
    expect(page.code).toBe(0);
    expect((await fy('sq-lead', ['topic', 'show', topic])).out).toContain('Why Tuesday');

    // Anything else (no open item is about it): ONE new item, type: got-it, on its topic, by `fy agenda add --file`.
    const item = await fy('sq-lead', ['agenda', 'add', '--file', await file('a.yaml', GOT_IT(topic))]);
    expect([item.code, item.err]).toEqual([0, '']);
    const id = idOf(item.out);
    expect(id).not.toBe('');
    expect((await fy('owner', ['topic', 'agenda', 'show', id])).out).toContain('got-it');
    expect((await fy('sq-lead', ['agenda', 'all'])).out).toContain('Why the launch is a Tuesday');

    // About an item that is open: show --yaml, the answer in `where`, put with the fields that still hold named.
    const yaml = await fy('sq-lead', ['agenda', 'show', id, '--yaml']);
    expect(yaml.code).toBe(0);
    const second = yaml.out.replace(FIRST_WHERE, SECOND_WHERE);
    expect(second).not.toBe(yaml.out);
    const answered = await fy('sq-lead', [
      'agenda',
      'put',
      id,
      '--file',
      await file('a2.yaml', second),
      '--still-true',
      'about,need',
    ]);
    expect([answered.code, answered.err]).toEqual([0, '']);
    expect((await fy('owner', ['topic', 'agenda', 'show', id])).out).toContain('Thursday clashes');

    // The owner acknowledges it: it leaves his list.
    const ack = await fy('owner', ['topic', 'agenda', 'answer', id, '--etag', await etagOf(id), '--reply', 'got-it']);
    expect([ack.code, ack.err]).toEqual([0, '']);
    expect((await fy('sq-lead', ['agenda', 'all'])).out).toContain('1 Got it answered');

    // He answered it already and asks about it again: the same put, type: got-it, and it stands on his list again.
    const closed = await fy('sq-lead', ['agenda', 'show', id, '--yaml']);
    expect(closed.code).toBe(0);
    let third = closed.out.replace(SECOND_WHERE, THIRD_WHERE);
    if (!/^type: got-it/mu.test(third)) third = `type: got-it\n${third}`;
    expect(third).toContain(THIRD_WHERE);
    const again = await fy('sq-lead', [
      'agenda',
      'put',
      id,
      '--file',
      await file('a3.yaml', third),
      '--still-true',
      'about,need',
    ]);
    expect([again.code, again.err]).toEqual([0, '']);
    expect((await fy('owner', ['topic', 'agenda', 'show', id])).out).toContain('two days to fix');
    expect((await fy('sq-lead', ['agenda', 'all'])).out).not.toContain('1 Got it answered');

    console.log(transcript.join('\n\n'));
  });
});

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE ONE-ITEM RULE IS TRUE, end to end and offline: a question the owner asks beside the work ends as ONE item they can
 * acknowledge (a Got it), a long answer sits on a page of the topic, and the item says it in a sentence or two. The commands below
 * are the ones `core/asks/instructions/asks.md` ("The owner reads only the agenda", "Items") names, run by the real `fy` against a real
 * `fyd` as a made-up ferret: `fy agenda add --file` (type: got-it, on its topic), `fy agenda show <id>` and `fy agenda show <id> --yaml` and
 * `fy agenda put <id> --file f --still-true …` with the answer in `where`, and `fy agenda add -k info --title … --premise … --context … "<answer>"` when no topic fits.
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

const FIRST_WHERE = 'He asked beside the work why Tuesday, and fewer people are out on a Tuesday.';
const SECOND_WHERE = 'He asked about it, and Thursday clashes with the offsite.';
const THIRD_WHERE = 'He asked again, and a Tuesday leaves two days to fix what breaks.';

const GOT_IT = (topic: string): string => `type: got-it
topic: ${topic}
title: Why the launch is a Tuesday
about: He asked beside the work why the launch is a Tuesday.
where: ${FIRST_WHERE}
need: not-needed
tabs: not-needed
after: Nothing; he can close it.
`;

const file = async (name: string, text: string): Promise<string> => {
  const path = join(scratch, name);
  await writeFile(path, text);
  return path;
};
const idOf = (out: string): string => /\b(A[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';

describe('a question beside the work, with the real CLI and a real daemon', () => {
  it('names the commands the section promises, and no command that is gone', async () => {
    const rule = await readFile(ASKS_RULE, 'utf8');
    const section = rule.slice(rule.indexOf('## The owner reads only the agenda'), rule.indexOf('## Items'));
    expect(section.length).toBeGreaterThan(0);
    for (const word of [
      'Split it into its wishes',
      '`fy agenda all`',
      '`show`',
      'Every such message gets an item they can press Got it on',
      'ONE item',
      'An answer about an open item goes into that item (`where`)',
      '`fy agenda add -k info --title "<what>" --premise "<header>" --context "<header>" "<answer>"`',
      'Only "thanks" or "ok" gets none',
    ])
      expect(section).toContain(word);
    for (const gone of ['patch', 'topic agenda new', 'topic agenda put', 'whereWeAre'])
      expect(section).not.toContain(gone);
    // The next step on an item they answered is the same `put` (Items), and a value they type into a form goes to its target.
    expect(rule).toContain('The next step is the next round of the same item (`put`), also after they answered.');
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
    const topic = idOf(made.out);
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
    // Read in full (`show`): what a wish may belong to is read whole before it is placed.
    const full = await fy('sq-lead', ['agenda', 'show', id]);
    expect([full.code, full.err]).toEqual([0, '']);
    expect(full.out).toContain('Why the launch is a Tuesday');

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
      'about',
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
      'about',
    ]);
    expect([again.code, again.err]).toEqual([0, '']);
    expect((await fy('owner', ['topic', 'agenda', 'show', id])).out).toContain('two days to fix');
    expect((await fy('sq-lead', ['agenda', 'all'])).out).not.toContain('1 Got it answered');

    // No topic fits: ONE `fy agenda add -k info` (a Got it).
    const loose = await fy('sq-lead', [
      'agenda',
      'add',
      '-k',
      'info',
      '--title',
      'Which port the relay uses',
      '--premise',
      'He asked beside the work which port.',
      '--context',
      'The relay listens on the port its config names.',
      'It is the port its config names.',
      '--json',
    ]);
    expect([loose.code, loose.err]).toEqual([0, '']);
    const looseId = idOf(loose.out) || ((loose.json as { items: { id: string }[] }).items.at(-1)?.id ?? '');
    expect(looseId).not.toBe('');

    // A second question about THAT item. A `-k info` item has no `where` (it holds its words in `why`): the answer goes in `why`, by the same
    // show --yaml and put (the refusal, if it comes, names what still holds).
    const looseYaml = await fy('sq-lead', ['agenda', 'show', looseId, '--yaml']);
    expect(looseYaml.code).toBe(0);
    expect(looseYaml.out, 'a -k info item holds the answer in why').toMatch(/^why:/mu);
    expect(looseYaml.out).not.toMatch(/^where:/mu);
    const reworded = looseYaml.out.replace(
      /^why:.*$/mu,
      'why: He asked again, and it is a port above 7000, so no root is needed.',
    );
    const loosePath = await file('l.yaml', reworded);
    const first = await fy('sq-lead', ['agenda', 'put', looseId, '--file', loosePath]);
    let put = first;
    if (first.code !== 0) {
      const named = /--still-true ([a-zA-Z,:]+)/u.exec(first.out + first.err)?.[1] ?? '';
      expect(named, first.out + first.err).not.toBe('');
      put = await fy('sq-lead', ['agenda', 'put', looseId, '--file', loosePath, '--still-true', named]);
    }
    expect(put.code, put.err + put.out).toBe(0);
    expect((await fy('owner', ['agenda', 'show', looseId, '--session', 'sq-lead'])).out).toContain('no root is needed');

    // He acknowledges it: it leaves his list.
    const doneLoose = await fy('owner', ['agenda', 'done', looseId, '--session', 'sq-lead']);
    expect(doneLoose.code, doneLoose.err + doneLoose.out).toBe(0);
    expect((await fy('sq-lead', ['agenda', 'ls'])).out).not.toContain('It is the port its config names.');

    // He had acknowledged it and asks again: the closed item cannot be put back (the refusal says it is closed), so the way is ONE new
    // item, `fy agenda add -k info` again. (The refusal does not yet say so itself.)
    const reopened = await fy('sq-lead', ['agenda', 'show', looseId, '--yaml']);
    expect(reopened.code).toBe(0);
    const refused = await fy('sq-lead', [
      'agenda',
      'put',
      looseId,
      '--file',
      await file(
        'l2.yaml',
        reopened.out.replace(/^why:.*$/mu, 'why: He asked a third time, and the relay port is set in the config.'),
      ),
      '--still-true',
      'title,howToResolve,context',
    ]);
    expect(refused.code).toBe(1);
    // The refusal names the way: it stays as it was, and what is new goes on a new item.
    expect(refused.out + refused.err).toContain(
      'that ask is closed: it stays as it was; put what is new on a new item (`agenda add`)',
    );
    const fresh = await fy('sq-lead', [
      'agenda',
      'add',
      '-k',
      'info',
      '--title',
      'Where the relay port is set',
      '--premise',
      'He asked a third time which port the relay uses.',
      '--context',
      'The port is set in the config.',
      'It is set in the config.',
    ]);
    expect([fresh.code, fresh.err]).toEqual([0, '']);
    expect((await fy('sq-lead', ['agenda', 'ls'])).out).toContain('It is set in the config.');

    console.log(transcript.join('\n\n'));
  });
});

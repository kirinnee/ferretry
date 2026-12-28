import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE SMALL ANSWERS OF THE ASKS INSTRUCTION WORK AS ONE FLOW, end to end and offline: `plugins/agenda/instructions/agenda.md` ("Every such
 * message ends on an item" and the YAML example under "Items") teaches a small answer as a `got-it` item, which needs no topic; a ferret that
 * wants one says `newTopic: "<title>"` the first time and `topic: <its id>` from then on. A made-up
 * ferret does exactly that with the REAL `fy` against a REAL `fyd`: the first message makes the topic and its item (the example of the
 * text, word for word), a second message adds an item on that topic, `fy agenda all` shows both, a later answer goes into `where` by
 * `put`, the owner presses Got it on the first, and a third message after it adds a third item on the same topic. Any step the daemon
 * refuses fails the test and names the step.
 */

setDefaultTimeout(180_000);

const ASKS_RULE = join(import.meta.dir, '../../../plugins/agenda/instructions/agenda.md');
const WITH_TOPICS = join(import.meta.dir, '../../../plugins/topics/instructions/agenda-topics.md');

let daemon: RealDaemon;
let scratch: string;

beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'sm-lead', mode: 'auto' }], {}, { workOn: true });
  scratch = await mkdtemp(join(tmpdir(), 'fy-small-questions-'));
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
const idOf = (out: string): string => /\b(A[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';

/** The example of the text, between its ```text fence: the first message's file, word for word. */
const exampleOf = (rule: string): string => {
  const start = rule.indexOf('```text');
  const end = rule.indexOf('```', start + 7);
  return rule
    .slice(start + 7, end)
    .split('\n')
    .map(line => line.replace(/^ {2}/u, ''))
    .join('\n')
    .trim();
};

const item = (topic: string, title: string, about: string, where: string) => `type: got-it
topic: ${topic}
title: "${title}"
about: "${about}"
where: "${where}"
need: "Press Got it."
tabs: not-needed
after: "Nothing more."
`;

describe('small answers on one topic, with the real CLI and a real daemon', () => {
  it('first message, second message, agenda all, a later answer in where, Got it, a third message after it', async () => {
    const transcript: string[] = [];
    const fy = async (actor: string, args: string[]) => {
      const ran = await daemon.fy(actor, args);
      transcript.push(
        `$ fy ${args.join(' ').replaceAll(scratch, '<dir>')}   (${actor === 'owner' ? 'owner' : 'ferret'}, exit ${String(ran.code)})\n${(ran.out + ran.err).trimEnd().slice(0, 600)}`,
      );
      return ran;
    };

    // The example of the text names no topic: as it stands, word for word, it is an item on no topic, also with topics on.
    const bare = exampleOf(await readFile(ASKS_RULE, 'utf8'));
    expect(bare).toStartWith('type: got-it\n');
    const plain = await fy('sm-lead', ['agenda', 'add', '--file', await file('plain.yaml', `${bare}\n`)]);
    expect([plain.code, plain.err], 'a plain answer').toEqual([0, '']);
    expect((await fy('sm-lead', ['topic', 'ls'])).out).not.toContain('The bus to the museum');
    expect((await fy('sm-lead', ['agenda', 'done', idOf(plain.out), '--result', 'Bus 12.', '--no-ack'])).code).toBe(0);

    // With the topic line of the text for items AND topics under `type`, it makes the topic and its item.
    const topicLine = (/newTopic: "<title>"/u.exec(await readFile(WITH_TOPICS, 'utf8'))?.[0] ?? '').replace(
      '<title>',
      'Small questions',
    );
    expect(topicLine).not.toBe('');
    const example = bare.replace('type: got-it\n', `type: got-it\n${topicLine}\n`);
    const first = await fy('sm-lead', ['agenda', 'add', '--file', await file('one.yaml', `${example}\n`)]);
    expect([first.code, first.err], 'first message').toEqual([0, '']);
    const firstId = idOf(first.out);
    expect(firstId).not.toBe('');
    const shown = await fy('sm-lead', ['agenda', 'show', firstId, '--yaml']);
    expect([shown.code, shown.err], 'show the first').toEqual([0, '']);
    // Copied from the text as it stands, the answer starts with the owner's own question as a quote, and the item takes it.
    expect(shown.out).toContain('> how does the bus go?');
    const topic = /^topic: (T[1-9][0-9]*)/mu.exec(shown.out)?.[1] ?? '';
    expect(topic, shown.out).not.toBe('');

    // Second message: `topic: <its id>`, its own title, on the same topic.
    const second = await fy('sm-lead', [
      'agenda',
      'add',
      '--file',
      await file(
        'two.yaml',
        item(topic, 'Opening hours on Sunday', 'When the shop is open.', 'It opens at ten and closes at six.'),
      ),
    ]);
    expect([second.code, second.err], 'second message').toEqual([0, '']);
    const secondId = idOf(second.out);
    expect(secondId).not.toBe('');
    expect(secondId).not.toBe(firstId);

    // `fy agenda all` shows both, so the next message finds them and makes no second item for the same thing.
    const all = await fy('sm-lead', ['agenda', 'all']);
    expect([all.code, all.err], 'agenda all').toEqual([0, '']);
    expect(all.out).toContain('The bus to the museum');
    expect(all.out).toContain('Opening hours on Sunday');

    // A later answer goes into `where` of the open item, by put, with the parts that still hold named.
    const yaml = await fy('sm-lead', ['agenda', 'show', firstId, '--yaml']);
    expect([yaml.code, yaml.err], 'show for put').toEqual([0, '']);
    const later = yaml.out.replace('Bus 12, every 20 minutes.', 'Bus 12, every 15 minutes.');
    expect(later).not.toBe(yaml.out);
    const put = await fy('sm-lead', [
      'agenda',
      'put',
      firstId,
      '--file',
      await file('one-again.yaml', later),
      '--still-true',
      'about,need',
    ]);
    expect([put.code, put.err], 'a later answer in where').toEqual([0, '']);
    expect((await fy('owner', ['topic', 'agenda', 'show', firstId])).out).toContain('every 15 minutes');

    // The owner presses Got it on the first.
    const etag = /^etag: (\S+)/mu.exec((await fy('sm-lead', ['agenda', 'show', firstId, '--yaml'])).out)?.[1] ?? '';
    expect(etag).not.toBe('');
    const pressed = await fy('owner', ['topic', 'agenda', 'answer', firstId, '--etag', etag, '--reply', 'got-it']);
    expect([pressed.code, pressed.err], 'Got it on the first').toEqual([0, '']);
    expect((await fy('sm-lead', ['agenda', 'all'])).out).toContain('Opening hours on Sunday');

    // A third message after it: a third item on the same topic is not refused.
    const third = await fy('sm-lead', [
      'agenda',
      'add',
      '--file',
      await file(
        'three.yaml',
        item(topic, 'Where to park the car', 'Parking near the old town.', 'The garage by the river has room.'),
      ),
    ]);
    expect([third.code, third.err], 'third message').toEqual([0, '']);
    const all3 = await fy('sm-lead', ['agenda', 'all']);
    expect(all3.out).toContain('Where to park the car');
    expect(all3.out).toContain('Opening hours on Sunday');
    // One topic holds all three: no second "Small questions".
    const topics = await fy('sm-lead', ['topic', 'ls']);
    expect(topics.out.split('Small questions').length - 1).toBe(1);

    console.log(transcript.join('\n\n'));
  });
});

import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { terminalStartWorld } from './support/terminal-start-world.ts';
import { ASKER } from './support/top-level-world.ts';

/**
 * WHAT IS WRITTEN TO THE AGENDA FROM A FERRET'S TERMINAL IS THAT FERRET'S (docs/agenda.md), through the real `fy`, a real daemon and a real terminal:
 * a topic and an item typed there stand under the ferret that opened it, and under nobody where a person typed them.
 */
setDefaultTimeout(240_000);

const { world, yardOf, typed, lineOf } = terminalStartWorld({ workOn: true });
const control = async (action: 'takeover' | 'handback'): Promise<void> => {
  const path = `/v1/ferrets/${ASKER.id}/surfaces/terminals/control`;
  const done = await world.daemon.call('POST', path, { action, key: 'shed' });
  expect(done.status, done.text).toBe(200);
};
const file = async (name: string, text: string): Promise<string> => {
  const path = join(await yardOf(), name);
  await writeFile(path, text);
  return path;
};
const itemOf = (title: string): string => `type: got-it
title: "${title}"
overview:
  - {label: You wanted, text: "A gate that shuts."}
now: |
  The new hinge holds.
tabs: not-needed
after: "Nothing more."
`;
const TOPIC =
  'title: The garden\npremise: What grows where.\ntabs:\n  - { id: status, title: Status, type: status, body: ok }\n';
const numberIn = (said: string, letter: 'A' | 'T'): string =>
  new RegExp(`\\b(${letter}[1-9][0-9]*)\\b`, 'u').exec(said)?.[1] ?? '';
const leadOf = async (kind: 'agendas' | 'topics', id: string): Promise<string | undefined> => {
  const read = await world.daemon.call('GET', `/v1/${kind}/${id.replace('T', 'A')}`);
  expect(read.status, read.text).toBe(200);
  return (JSON.parse(read.text) as { lead?: string }).lead;
};
/** What `fy` said, typed by hand in the ferret's own terminal. */
const typedByHand = async (name: string, line: string): Promise<string> => {
  const out = join(await yardOf(), name);
  const script = await file(`${name}.sh`, `(${await lineOf(line)}) > '${out}.part' 2>&1\nmv '${out}.part' '${out}'\n`);
  const sent = await world.daemon.fy(ASKER.id, ['terminal', 'send', 'shed', `sh '${script}'`, '-k', 'enter']);
  expect(sent.code, sent.err).toBe(0);
  for (let look = 0; look < 300; look += 1) {
    const said = await readFile(out, 'utf8').catch(() => undefined);
    if (said !== undefined) return said;
    await Bun.sleep(100);
  }
  throw new Error(`nothing came of: ${line}`);
};
/** The name the terminal holds, read from its own shell. */
let shed = '';

it('a topic and an item typed in a terminal the ferret opened are that ferret’s', async () => {
  const opened = await world.daemon.fy(ASKER.id, ['terminal', 'open', 'shed']);
  expect(opened.code, opened.err).toBe(0);
  const topic = await typedByHand('topic.txt', `topic new --file '${await file('t.yaml', TOPIC)}'`);
  expect(await leadOf('topics', numberIn(topic, 'T')), topic).toBe(ASKER.id);
  const item = await typedByHand('item.txt', `agenda add --file '${await file('i.yaml', itemOf('The gate shuts'))}'`);
  expect(await leadOf('agendas', numberIn(item, 'A')), item).toBe(ASKER.id);
  const own = await world.daemon.fy(ASKER.id, ['agenda', 'all']);
  expect(own.out).toContain('The gate shuts');

  const listed = JSON.parse((await world.daemon.call('GET', `/v1/ferrets/${ASKER.id}/terminals`)).text) as {
    terminals: { id: string; name?: string }[];
  };
  const named = await typedByHand('name.txt', `--version; echo "name=$FY_TERMINAL"`);
  shed = /name=(\S+)/u.exec(named)?.[1] ?? '';
  expect(shed).toEndWith(`/${ASKER.id}/${listed.terminals.find(each => each.name === 'shed')?.id ?? 'none'}`);
});

it('it is read, changed and done there as the ferret’s own, and the same request sent twice makes one item', async () => {
  const path = await file('second.yaml', itemOf('The hinge is oiled'));
  const added = await typed(shed, 'agenda', 'add', '--file', path);
  expect(added.code, added.said).toBe(0);
  const id = numberIn(added.said, 'A');
  const all = await typed(shed, 'agenda', 'all');
  expect(all.said).toContain('The hinge is oiled');
  const done = await typed(shed, 'agenda', 'done', id, '--note', 'no more to do');
  expect(done.code, done.said).toBe(0);
  const after = await world.daemon.call('GET', `/v1/agendas/${id}`);
  expect((JSON.parse(after.text) as { state: string }).state).toBe('dismissed');

  const item = JSON.parse((await typed(shed, 'agenda', 'show', id, '--json')).said || 'null') as unknown;
  expect(item).not.toBeNull();
  const body = {
    action: 'add',
    subject: 'It rains',
    why: 'It rains',
    howToResolve: 'Press Got it.',
    notice: true,
  };
  const at = `/v1/ferrets/${ASKER.id}/agenda?terminal=${encodeURIComponent(shed)}`;
  const twice = [1, 2].map(() => ({ 'x-fy-request-id': 'rain-1' }));
  const ids: string[] = [];
  for (const headers of twice) {
    const answer = await world.daemon.call('POST', at, body, headers);
    expect(answer.status, answer.text).toBe(200);
    ids.push((JSON.parse(answer.text) as { added: string }).added);
  }
  expect(ids[0]).toBe(ids[1] as string);
});

it('a person who took the terminal over writes as a person, until they hand it back', async () => {
  const path = await file('third.yaml', itemOf('The path is swept'));
  await control('takeover');
  const mine = await typed(shed, 'agenda', 'add', '--file', path);
  expect(mine.code, mine.said).toBe(0);
  expect(await leadOf('agendas', numberIn(mine.said, 'A'))).toBeUndefined();
  await control('handback');
  const its = await typed(shed, 'agenda', 'add', '--new', '--file', path);
  expect(its.code, its.said).toBe(0);
  expect(await leadOf('agendas', numberIn(its.said, 'A'))).toBe(ASKER.id);
});

it('a terminal nobody knows writes nothing and says what to do', async () => {
  const lost = shed.replace(/[^/]+$/u, 'ffffffffffff');
  const { code, said } = await typed(lost, 'agenda', 'add', '--file', await file('fourth.yaml', itemOf('Nowhere')));
  expect(code).not.toBe(0);
  expect(said).toContain('Open a new terminal');
});

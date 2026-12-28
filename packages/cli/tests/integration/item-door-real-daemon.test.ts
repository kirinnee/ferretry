import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE ONE DOOR, with a real ferret token on a real daemon (the proof read 1 asked for: a path that reads right to its writer and has no
 * real test is where the bug was). A ferret adds an item as a file, reads it back with `show --yaml`, puts it back unchanged ("no change",
 * the page and his ticks stay) and changed (the still-true check is on), and a sub-ferret raises nothing.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fy-item-door-'));
  daemon = await bootRealDaemon(
    [
      { id: 'g1', mode: 'auto' },
      { id: 'g2', mode: 'auto', parent: 'g1' },
    ],
    {},
    { workOn: true },
  );
});
afterAll(async () => {
  await daemon?.dispose();
  await rm(dir, { recursive: true, force: true });
});

const FILE = `newTopic: Garden shed
title: Three jobs on the frame
type: todo
overview:
  - {label: You wanted, text: "The frame needs three jobs."}
now: |
  The shed in the garden is being built. Its base stands, the frame comes next.

  The base is level.

  Tick them as you finish.
tabs: not-needed
steps:
  - id: level
    text: Check the base
  - id: brace
    text: Fit the braces
    detail: Corner ones first.
  - id: paint
    text: Paint the boards
after: Then the roof is ordered.
`;

const write = async (name: string, text: string): Promise<string> => {
  const path = join(dir, name);
  await writeFile(path, text);
  return path;
};

describe('fy agenda add --file / show --yaml / put --file, as a ferret, on a real daemon', () => {
  let id = '';
  let shown = '';

  it('adds an item as a file: the topic and the item are made by one request', async () => {
    const added = await daemon.fy('g1', ['agenda', 'add', '--file', await write('item.yaml', FILE)]);
    expect(added.code, added.err).toBe(0);
    const found = /item (A\d+) created/u.exec(added.out);
    expect(found, added.out).not.toBeNull();
    id = (found as RegExpExecArray)[1] as string;
  });

  it('the old fields sent past `fy`, to the item route itself, are refused by name and nothing is written', async () => {
    const as = { authorization: `Bearer ${daemon.tokenOf('g1')}` };
    const before = (await daemon.call('GET', '/v1/ferrets/g1/agenda', undefined, as)).text;
    const sent = await daemon.call(
      'POST',
      '/v1/agendas',
      { item: { kind: 'choice', title: 'Region', premise: 'A relay ships Friday', context: 'Two regions are near' } },
      { ...as, 'x-fy-request-id': crypto.randomUUID() },
    );
    expect(sent.status, sent.text).toBe(400);
    expect(sent.text).toContain('context is gone');
    expect(sent.text).toContain('overview');
    expect(sent.text).toMatch(/kind|premise/u);
    const after = (await daemon.call('GET', '/v1/ferrets/g1/agenda', undefined, as)).text;
    const items = (text: string): unknown => (JSON.parse(text) as { items: unknown }).items;
    expect(items(after)).toEqual(items(before));
  });

  it('show --yaml gives the ferret the ITEM file (type, steps, etag), not the old shape', async () => {
    const out = await daemon.fy('g1', ['agenda', 'show', id, '--yaml']);
    expect(out.code, out.err).toBe(0);
    shown = out.out;
    expect(shown).toContain('type: todo');
    expect(shown).toContain('steps:');
    expect(shown).toContain('etag:');
    expect(shown).not.toMatch(/^kind: agenda/mu);
  });

  it('his tick shows in the file as a comment, never as a key', async () => {
    const ticked = await daemon.call(
      'PUT',
      `/v1/agendas/${id}/ticks`,
      { round: 1, step: 'level', text: 'Check the base', done: true },
      { 'x-fy-request-id': crypto.randomUUID() },
    );
    expect(ticked.status, ticked.text).toBe(200);
    const out = await daemon.fy('g1', ['agenda', 'show', id, '--yaml']);
    expect(out.out).toContain('done level; open brace, paint');
    expect(out.out).not.toMatch(/^ticks:/mu);
    shown = out.out;
  });

  it('put of the file unchanged is "no change" and his tick stays', async () => {
    const put = await daemon.fy('g1', ['agenda', 'put', id, '--file', await write('same.yaml', shown)]);
    expect(put.code, put.err).toBe(0);
    expect(put.out).toContain('no change');
    const read = await daemon.call('GET', `/v1/agendas/${id}`);
    expect(JSON.parse(read.text).page.ticks.done.level).toBeDefined();
  });

  it('put changed: the still-true check is on (the ferret names what it left as it was), and the tick stays', async () => {
    const edited = shown.replace('The base is level.', 'The braces are next.');
    expect(edited).not.toBe(shown);
    const refused = await daemon.fy('g1', ['agenda', 'put', id, '--file', await write('edited.yaml', edited)]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('steps');
    // the sentence says the names to write (for a to-do the list of steps is `steps`, never the form field it projects to)
    const named = /--still-true ([\w,:-]+)/u.exec(refused.err)?.[1] ?? '';
    expect(named.split(',')).toEqual(['steps']);
    const written = await daemon.fy('g1', [
      'agenda',
      'put',
      id,
      '--file',
      await write('edited2.yaml', edited),
      '--still-true',
      named,
    ]);
    expect(written.code, written.err).toBe(0);
    expect(written.out).toContain('written');
    const read = JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text);
    expect(read.page.ticks.done.level).toBeDefined();
    expect(read.agenda.whereWeAre).toContain('The braces are next.');
  });

  it('the older way (fy topic agenda put) of a changed document is refused for an item with a page, naming the item verbs', async () => {
    const old = await daemon.fy('g1', ['topic', 'agenda', 'show', id, '--yaml']);
    expect(old.code, old.err).toBe(0);
    const changed = old.out.replace(/whereWeAre: .*/u, 'whereWeAre: Something else entirely.');
    const put = await daemon.fy('g1', ['topic', 'agenda', 'put', id, '--file', await write('old.yaml', changed)]);
    expect(put.code).toBe(1);
    expect(put.err).toContain('fy agenda show');
    const read = JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text);
    expect(read.page.ticks.done.level).toBeDefined();
  });

  it('a sub-ferret raises nothing through the file either', async () => {
    const added = await daemon.fy('g2', [
      'agenda',
      'add',
      '--file',
      await write('sub.yaml', FILE.replace('Garden shed', 'Sub shed')),
    ]);
    expect(added.code).toBe(1);
    expect(added.err).toMatch(/sub-ferret|lead/u);
  });

  it('the repeat of a run that stopped half way names the topic it left (a new CLI run is a new request)', async () => {
    const first = await daemon.fy('g1', [
      'agenda',
      'add',
      '--file',
      await write(
        'again.yaml',
        FILE.replace('Garden shed', 'Again shed')
          .replace('Three jobs on the frame', 'Weld the gate hinges')
          .replace('The frame needs three jobs.', 'The gate needs new hinges.'),
      ),
    ]);
    expect(first.code, first.err).toBe(0);
    const second = await daemon.fy('g1', [
      'agenda',
      'add',
      '--file',
      await write(
        'again2.yaml',
        FILE.replace('Garden shed', 'Again shed')
          .replace('Three jobs on the frame', 'Weld the gate hinges')
          .replace('The frame needs three jobs.', 'The gate needs new hinges.'),
      ),
    ]);
    expect(second.code).toBe(1);
    expect(second.err).toContain('This looks like');
  });
});

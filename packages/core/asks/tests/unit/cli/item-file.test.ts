import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import { ticksComment } from '../../../cli/lib/agenda-doc.ts';
import { ItemDocumentSchema, pageOf, projectItem } from '../../../contract/v2/index.ts';
import manifest from '../../../manifest.ts';

const FILE = `topic: T12
title: Three jobs on the frame
type: todo
overview:
  - {label: You wanted, text: Three jobs on the frame}
now: |
  The frame needs three jobs. The base is level.

  Tick them as you finish.
tabs: not-needed
steps:
  - id: level
    text: Check the base
after: Then the roof is ordered.
`;

function rig(options: {
  readonly file?: string;
  readonly fail?: (route: string) => Error | undefined;
  readonly reply?: (route: string) => unknown;
}) {
  const calls: { route: string; body?: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, body: (init as { body?: unknown } | undefined)?.body });
      const failure = options.fail?.(route);
      if (failure !== undefined) throw failure;
      return (options.reply?.(route) ?? { id: 'A13', topic: 'A12', etag: 'A13.v1', changed: true }) as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const half = cli.build?.({
    manifest,
    client,
    io,
    env: { FY_SESSION_ID: 'f1' },
    readText: async () => options.file ?? '',
    clock: { now: () => ({}) as never, nowMs: () => Date.parse('2026-12-23T09:00:00.000Z') },
  });
  if (half === undefined) throw new Error('missing CLI half');
  const verb = async (name: string, args: string[], flags: VerbInvocation['options']) =>
    await (half.verbs as unknown as Record<string, (invocation: VerbInvocation) => Promise<number>>)[name]?.({
      args,
      options: flags,
    });
  return { calls, out, err, verb };
}

describe('fy agenda add --file (one door)', () => {
  test('a file with type goes to POST /v1/agendas as {item}', async () => {
    const t = rig({ file: FILE });
    expect(await t.verb('agenda add', [], { file: 'f.yaml' })).toBe(0);
    expect(t.calls.map(call => call.route)).toEqual(['POST /v1/agendas']);
    expect(t.calls[0]?.body).toMatchObject({ item: { type: 'todo', topic: 'A12' } });
    expect(t.out.join('')).toContain('A13');
  });

  test('a file without type is told what a file needs, and nothing is sent', async () => {
    const t = rig({ file: 'title: x\n' });
    expect(await t.verb('agenda add', [], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('needs `type:`');
    // An item names no topic of necessity (with topics off there is none): the refusal sends no ferret after one.
    expect(t.err.join('')).not.toContain('newTopic');
    expect(t.err.join('')).not.toContain('topic: T12');
    expect(t.err.join('')).toContain('overview is up to 3 boxes');
    expect(t.err.join('')).toContain('now is about 80 words');
    expect(t.calls).toEqual([]);
  });

  test('a file larger than a topic or an agenda may be is refused with that sentence, and nothing is sent', async () => {
    const t = rig({ file: `title: ${'x'.repeat(4 * 1024 * 1024)}\n` });
    expect(await t.verb('agenda add', [], { file: 'big.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('big.yaml is larger than a topic or an agenda may be');
    expect(t.calls).toEqual([]);
  });

  test('a file that does not parse is refused with the line of the first fault, and nothing is sent', async () => {
    const t = rig({ file: 'title: fine\nafter: "never closed\n' });
    expect(await t.verb('agenda add', [], { file: 'bad.yaml' })).toBe(1);
    expect(t.err.join('')).toMatch(/bad\.yaml does not parse: line \d+: /u);
    expect(t.calls).toEqual([]);
  });

  test('an item made with no topic says only that it is created, never "on its topic"', async () => {
    const t = rig({ file: FILE, reply: () => ({ id: 'A13', etag: 'A13.v1', changed: true }) });
    expect(await t.verb('agenda add', [], { file: 'f.yaml' })).toBe(0);
    expect(t.out.join('')).toContain('item A13 created (A13.v1)');
    expect(t.out.join('')).not.toContain('its topic');
    const own = rig({ file: FILE, reply: () => ({ id: 'A13', topic: 'A13', etag: 'A13.v1', changed: true }) });
    await own.verb('agenda add', [], { file: 'f.yaml' });
    expect(own.out.join('')).toContain('item A13 created (A13.v1)');
    const named = rig({ file: FILE });
    await named.verb('agenda add', [], { file: 'f.yaml' });
    expect(named.out.join('')).toContain('item A13 created on #T12 (A13.v1)');
  });

  test('what else is open stands under that line, and an answer that says nothing of it, or something else, prints the line alone', async () => {
    const beside = {
      count: 3,
      items: [
        { id: 'A8', from: 'amber', title: 'Driver pay', words: 'What should we pay a driver?' },
        { id: 'A5', from: 'cedar', title: 'Lamp in the cellar', words: 'It is dark there.' },
      ],
    };
    const made = { id: 'A13', topic: 'T12', etag: 'A13.v1', changed: true };
    const printed = async (reply: object, file = FILE) => {
      const t = rig({ file, reply: () => reply });
      expect(await t.verb('agenda add', [], { file: 'f.yaml' })).toBe(0);
      return t.out.join('').trimEnd().split('\n');
    };
    expect(await printed({ ...made, beside })).toEqual([
      expect.stringContaining('item A13 created on #T12 (A13.v1)'),
      'Open with the owner from other ferrets of your project (3), the likeliest first:',
      'A8 «Driver pay» (amber): "What should we pay a driver?"',
      'A5 «Lamp in the cellar» (cedar): "It is dark there."',
      'and 1 more',
      expect.stringMatching(
        /^Would ONE answer of the owner settle yours and one of these\? Then: fy agenda merge A13 --into <its number> --same --why "<reason>" \(/u,
      ),
    ]);
    // A hint of the daemon and the list both stand, the hint first.
    const both = await printed({ ...made, hint: 'The plan asks that already.', beside });
    expect(both.slice(1, 3)).toEqual(['The plan asks that already.', expect.stringMatching(/^Open with the owner/u)]);
    expect(both).toHaveLength(7);
    expect(await printed({ ...made, beside: { count: 0, items: 'none' } })).toHaveLength(1);
    expect(await printed(made)).toHaveLength(1);
  });

  test('-f, --json and --new with its reason; words or a flag it does not have beside the file are refused, and nothing is sent', async () => {
    const short = rig({ file: FILE });
    expect(await short.verb('agenda add', [], { f: 'f.yaml', json: true, new: true, reason: 'another frame' })).toBe(0);
    expect(short.calls[0]?.body).toMatchObject({ newItem: { reason: 'another frame' } });
    expect(JSON.parse(short.out.join(''))).toMatchObject({ id: 'A13', etag: 'A13.v1' });
    for (const [args, flags, says] of [
      [
        [],
        { file: 'f.yaml', kind: 'todo' },
        'unknown option --kind; it takes --json, --file, --new, --same-as, --reason',
      ],
      [[], { file: 'f.yaml', session: 'f2' }, 'unknown option --session'],
      [['Fit', 'it'], { file: 'f.yaml' }, 'it takes 0 words, not 2 (Fit it)'],
    ] as const) {
      const t = rig({ file: FILE });
      expect(await t.verb('agenda add', [...args], flags)).toBe(1);
      expect(t.err.join('')).toContain(says);
      expect(t.err.join('')).toContain('usage: fy agenda add --file <path|->');
      expect(t.calls).toEqual([]);
    }
  });

  test('a gap the refusal of the old flags left open is named, and never reaches the owner', async () => {
    const t = rig({ file: FILE.replace('The base is level.', 'FILL IN: how far it is') });
    expect(await t.verb('agenda add', [], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('write now first: "FILL IN:" still stands there');
    expect(t.calls).toEqual([]);
  });

  test('a daemon from before items answers a plain sentence, never a raw schema error', async () => {
    const old = new Error('invalid body — agenda: Invalid input; item: Unrecognized key: "item"');
    const t = rig({ file: FILE, fail: route => (route === 'POST /v1/agendas' ? old : undefined) });
    expect(await t.verb('agenda add', [], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('update the daemon');
    expect(t.err.join('')).not.toContain('Unrecognized key');
  });
});

describe('fy agenda put with an item file', () => {
  test("type in the file: PUT /v1/agendas/:id {etag, item}; no type: today's put is untouched", async () => {
    const t = rig({ file: `etag: A13.v1\n${FILE}` });
    expect(await t.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(0);
    expect(t.calls.map(call => call.route)).toEqual(['PUT /v1/agendas/:id']);
    expect(t.calls[0]?.body).toMatchObject({ etag: 'A13.v1', item: { type: 'todo' } });
    const old = rig({
      file: 'etag: A3.v2\nkind: choice\ntitle: Relay\nwhy: Pick.\noptions:\n  - label: East\n  - label: West\ntabs: []\n',
    });
    await old.verb('agenda put <id>', ['A3'], { file: 'f.yaml' });
    expect(old.calls[0]?.route).toBe('PUT /v1/ferrets/:ferretId/agenda/:id');
  });
});

describe('ticks as a comment', () => {
  test('which steps are done and which are open', () => {
    const page = {
      v: 1,
      type: 'todo',
      leftOut: [],
      tabs: [],
      steps: [
        { id: 'a', text: 'A' },
        { id: 'b', text: 'B' },
      ],
      ticks: { round: 2, done: { a: '2026-12-23T12:00:00.000Z' } },
    } as never;
    expect(ticksComment(page)).toEqual(['His ticks, round 2: done a; open b.']);
  });
});

describe('fy agenda show --yaml of an item', () => {
  const item = ItemDocumentSchema.parse(
    itemFile({
      topic: 'A12',
      title: 'Three jobs on the frame',
      type: 'todo',
      about: 'The frame needs three jobs.',
      where: 'The base is level.',
      need: 'Tick them as you finish.',
      tabs: 'not-needed',
      steps: [
        { id: 'level', text: 'Check the base' },
        { id: 'brace', text: 'Fit the braces' },
      ],
      after: 'Then the roof.',
    }),
  );
  const projection = projectItem(item, { topic: 'A12', tabTitles: {} });
  const AT = '2026-12-23T12:00:00.000Z';
  const read = {
    etag: 'A13.v1',
    topic: 'A12',
    agenda: {
      title: item.title,
      topic: 'A12',
      premise: projection.premise,
      whereWeAre: projection.whereWeAre,
      rounds: projection.rounds,
      links: projection.links,
    },
    page: pageOf(projection, { round: 1, done: { level: AT } } as never),
  };
  const asksDocument = new Error('A13 is an agenda: read it with `fy agenda show A13 --yaml` (an item)');

  test('an item with no topic (its topic is its own id) is printed with no topic line, so a copy of the file for a new item is not refused', async () => {
    const t = rig({
      fail: route => (route === 'GET /v1/ferrets/:ferretId/agenda/:id/document' ? asksDocument : undefined),
      reply: route => (route === 'GET /v1/agendas/:id' ? { ...read, topic: 'A13' } : undefined),
    });
    expect(await t.verb('agenda show <id>', ['A13'], { yaml: true })).toBe(0);
    expect(t.out.join('')).not.toMatch(/^topic:/mu);
    const named = rig({
      fail: route => (route === 'GET /v1/ferrets/:ferretId/agenda/:id/document' ? asksDocument : undefined),
      reply: route => (route === 'GET /v1/agendas/:id' ? read : undefined),
    });
    expect(await named.verb('agenda show <id>', ['A13'], { yaml: true })).toBe(0);
    expect(named.out.join('')).toMatch(/^topic: T12$/mu);
  });

  test("the ferret gets the item file with his ticks as a comment, when today's document read refuses an agenda", async () => {
    const t = rig({
      fail: route => (route === 'GET /v1/ferrets/:ferretId/agenda/:id/document' ? asksDocument : undefined),
      reply: route => (route === 'GET /v1/agendas/:id' ? read : undefined),
    });
    expect(await t.verb('agenda show <id>', ['A13'], { yaml: true })).toBe(0);
    const shown = t.out.join('');
    expect(shown).toContain('type: todo');
    expect(shown).toContain('etag: A13.v1');
    expect(shown).toContain('done level; open brace');
    expect(shown).toContain('not-needed');
    expect(shown).not.toMatch(/^ticks:/mu);
    expect(t.err.join('')).toBe('');
  });

  test('an agenda with no page keeps its own refusal sentence', async () => {
    const t = rig({
      fail: route => (route === 'GET /v1/ferrets/:ferretId/agenda/:id/document' ? asksDocument : undefined),
      reply: route => (route === 'GET /v1/agendas/:id' ? { ...read, page: undefined } : undefined),
    });
    expect(await t.verb('agenda show <id>', ['A13'], { yaml: true })).toBe(1);
    expect(t.err.join('')).toContain('is an agenda');
  });

  test('what show printed, put back unchanged, goes as the item with its etag', async () => {
    const shown = rig({
      fail: route => (route === 'GET /v1/ferrets/:ferretId/agenda/:id/document' ? asksDocument : undefined),
      reply: route => (route === 'GET /v1/agendas/:id' ? read : undefined),
    });
    await shown.verb('agenda show <id>', ['A13'], { yaml: true });
    const put = rig({ file: shown.out.join(''), reply: () => ({ etag: 'A13.v1', changed: false }) });
    expect(await put.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(0);
    expect(put.calls[0]?.route).toBe('PUT /v1/agendas/:id');
    expect(put.calls[0]?.body).toMatchObject({
      etag: 'A13.v1',
      item: { type: 'todo', topic: 'A12', tabs: 'not-needed' },
    });
    expect(put.out.join('')).toContain('no change');
  });

  test('the answer of a put that took out a ticked step says he had ticked it', async () => {
    const put = rig({
      file: 'etag: A13.v1\n' + FILE,
      reply: () => ({ etag: 'A13.v2', changed: true, hadTicked: ['Fit the braces'] }),
    });
    expect(await put.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(0);
    expect(put.out.join('')).toContain('he had ticked: «Fit the braces»');
  });
});

describe('a topic in an item’s file', () => {
  test('topic: T12 and "#T12" are the topic kept as A12; A12 and ^A12 are none, and the cure is said', async () => {
    for (const typed of ['A12', '^A12']) {
      const t = rig({ file: FILE.replace('topic: T12', `topic: ${typed}`) });
      expect(await t.verb('agenda add', [], { file: 'f.yaml' })).toBe(1);
      expect(t.err.join('')).toContain(`"${typed}" is no topic: write it like T12`);
      expect(t.calls).toEqual([]);
    }
    for (const typed of ['T12', '"#T12"']) {
      const t = rig({ file: FILE.replace('topic: T12', `topic: ${typed}`) });
      expect(await t.verb('agenda add', [], { file: 'f.yaml' })).toBe(0);
      expect(t.calls[0]?.body).toMatchObject({ item: { topic: 'A12' } });
    }
  });

  test('words behind a bare #T3 would be lost: the file is refused with its line, on add and on put, and nothing is sent', async () => {
    const t = rig({ file: FILE.replace('is ordered.', 'is ordered, see #T3 for the plan.') });
    expect(await t.verb('agenda add', [], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('f.yaml, line 14: YAML reads #T3 as a comment');
    expect(await t.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(1);
    expect(t.calls).toEqual([]);
  });

  test('a verb of an item with no number is an error, and touches nothing', async () => {
    const t = rig({ file: FILE });
    for (const verb of [
      'topic agenda put <id>',
      'topic agenda answer <id>',
      'agenda doc put <id>',
      'agenda doc answer <id>',
    ])
      expect(await t.verb(verb, [], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('nothing is named: write its number, like A12');
    expect(t.calls).toEqual([]);
  });
});

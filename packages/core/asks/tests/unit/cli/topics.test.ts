import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

const TOPIC_READ = { id: 'A1', etag: 'A1.v1', topic: { title: 'T', premise: 'P', context: '', tabs: [] } };
const AGENDA_READ = {
  id: 'A2',
  etag: 'A2.v1',
  agenda: {
    title: 'A',
    topic: 'A1',
    premise: 'P',
    context: '',
    whereWeAre: 'W',
    rounds: [
      {
        action: { type: 'got-it' },
        after: 'x',
        reply: { at: '2026-12-17T00:00:00.000Z', by: 'host', answer: { effect: 'done' } },
      },
    ],
    links: { tasks: [], artifacts: [] },
  },
};

function run(files: Record<string, string> = {}, answers: Record<string, unknown> = {}, owner = false) {
  const calls: {
    route: string;
    init?: {
      params?: Record<string, string>;
      query?: Record<string, string>;
      body?: unknown;
      headers?: Record<string, string>;
    };
  }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const replies: Record<string, unknown> = {
    'POST /v1/topics': { id: 'A1', etag: 'A1.v1' },
    'GET /v1/topics': { rows: [{ id: 'A1', title: 'Release 5', state: 'open' }] },
    'GET /v1/topics/:id': TOPIC_READ,
    'PUT /v1/topics/:id': { etag: 'A1.v2', changed: true },
    'POST /v1/agendas': { id: 'A2', etag: 'A2.v1' },
    'GET /v1/agendas': { agendas: [{ id: 'A2', title: 'Spec', state: 'open', action: 'got-it' }] },
    'GET /v1/agendas/:id': AGENDA_READ,
    'PUT /v1/agendas/:id': { etag: 'A2.v2', changed: false },
    'POST /v1/agendas/:id/answer': { answered: true },
    ...answers,
  };
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, ...(init === undefined ? {} : { init: init as never }) });
      const answer = replies[route];
      return (typeof answer === 'function' ? answer(init) : answer) as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = {
    out: text => out.push(text.replace(/\n$/u, '')),
    err: text => err.push(text.replace(/\n$/u, '')),
    isTty: false,
  };
  const half = cli.build?.({
    manifest,
    client,
    io,
    env: owner ? {} : { FY_SESSION_ID: 'f1' },
    readText: async path => {
      const found = files[path];
      if (found === undefined) throw new Error(`no such file ${path}`);
      return found;
    },
    clock: { now: () => ({}) as never, nowMs: () => 0 },
  });
  if (half === undefined) throw new Error('missing CLI half');
  const verb = async (name: string, args: string[] = [], options: VerbInvocation['options'] = {}) =>
    await (half.verbs as unknown as Record<string, (invocation: VerbInvocation) => Promise<number>>)[name]?.({
      args,
      options,
    });
  return { calls, out, err, verb };
}

const AGENDA_FILE =
  'title: Spec ready\ntopic: T1\npremise: Done.\nwhereWeAre: Waiting.\nrounds:\n  - { action: { type: got-it }, after: Closed. }\n';

describe('the agenda put of a file made by hand', () => {
  test('agenda put strips only the read-only reply and refuses a misspelled round field by name', async () => {
    const document = structuredClone(AGENDA_READ);
    Object.assign(document.agenda, { topic: 'T1' });
    Object.assign(document.agenda.rounds[0] as object, { due: 'Tomorrow' });
    const r = run({ 'misspelled.yaml': JSON.stringify({ etag: document.etag, agenda: document.agenda }) });
    expect(await r.verb('topic agenda put <id>', ['A2'], { file: 'misspelled.yaml' })).toBe(1);
    expect(r.err.join('\n')).toContain('due');
    expect(r.err.join('\n')).toContain('agenda.rounds.0');
    expect(r.calls).toEqual([]);
  });
});

describe('fy topic agenda', () => {
  test('new, show and put', async () => {
    const put = `etag: A2.v1\nagenda:\n  title: A\n  topic: T1\n  premise: P\n  whereWeAre: W\n  rounds:\n    - action: { type: got-it }\n      after: x\n      reply: { at: "2026-12-17T00:00:00.000Z", by: host, answer: { effect: done } }\n    - action: { type: got-it }\n      after: y\n`;
    const r = run({
      'a.yaml': AGENDA_FILE,
      'w.yaml': `agenda:\n  title: A\n  topic: T1\n  premise: P\n  whereWeAre: W\n  rounds: [ { action: { type: got-it }, after: x } ]\n`,
      'p.yaml': put,
    });
    expect(await r.verb('topic agenda new', [], { file: 'a.yaml' })).toBe(0);
    expect(await r.verb('topic agenda new', [], { file: 'w.yaml' })).toBe(0);
    expect(r.out[0]).toContain('agenda A2 created');
    expect(await r.verb('topic agenda show <id>', ['A2'], {})).toBe(0);
    expect(await r.verb('topic agenda show <id>', ['A2'], { yaml: true })).toBe(0);
    expect(r.out.at(-1)).toContain('fy topic agenda put A2 --file');
    expect(await r.verb('topic agenda put <id>', ['A2'], { file: 'p.yaml' })).toBe(0);
    expect(r.out.at(-1)).toBe('A2: no change');
    // a reply read back from `show` is dropped: the owner's words are not the writer's to send
    const sent = r.calls.find(call => call.route === 'PUT /v1/agendas/:id')?.init?.body as {
      agenda: { rounds: object[] };
    };
    expect(sent.agenda.rounds[0]).toEqual({ action: { type: 'got-it' }, after: 'x' });
  });

  test('put leaves a file with no rounds alone for the daemon to refuse', async () => {
    const r = run({ 'p.yaml': 'etag: A2.v1\nagenda: { title: A }\n' });
    expect(await r.verb('topic agenda put <id>', ['A2'], { file: 'p.yaml' })).toBe(1);
    expect(r.err[0]).toContain('not a valid document');
    const other = run({
      'p.yaml': 'etag: A2.v1\nagenda:\n  title: A\n  topic: T1\n  premise: P\n  whereWeAre: W\n  rounds: [ 3 ]\n',
    });
    expect(await other.verb('topic agenda put <id>', ['A2'], { file: 'p.yaml' })).toBe(1);
  });

  test('a later reply takes a time or none: with none the daemon sets it and the answer says when it is back', async () => {
    const r = run({}, { 'POST /v1/agendas/:id/answer': { answered: true, until: '2026-12-31T10:00:00.000Z' } });
    expect(await r.verb('topic agenda answer <id>', ['A2'], { etag: 'A2.v1', later: true })).toBe(0);
    expect(r.out.at(-1)).toBe('A2 answered, back on 2026-12-31T10:00:00.000Z');
    expect(await r.verb('topic agenda answer <id>', ['A2'], { etag: 'A2.v1', later: '2027-02-01T00:00:00.000Z' })).toBe(
      0,
    );
    const bodies = r.calls.map(call => (call.init as { body: { reply: unknown } }).body.reply);
    expect(bodies).toEqual([{ type: 'later' }, { type: 'later', until: '2027-02-01T00:00:00.000Z' }]);
  });

  test('a form’s own field may be called topic: its value is an answer, never read as a topic', async () => {
    const r = run({ 'v.yaml': 'topic: Cars\n' });
    expect(await r.verb('topic agenda answer <id>', ['A2'], { etag: 'A2.v1', values: 'v.yaml' })).toBe(0);
    const reply = (r.calls.at(-1) as { init: { body: { reply: unknown } } }).init.body.reply;
    expect(reply).toEqual({ type: 'form', values: { topic: 'Cars' } });
  });

  test('a pick-many reply is a list of the options picked, sent as a list', async () => {
    const r = run({ 'v.yaml': 'regions:\n  - eu\n  - us\n' });
    expect(await r.verb('topic agenda answer <id>', ['A2'], { etag: 'A2.v1', values: 'v.yaml' })).toBe(0);
    const reply = (r.calls.at(-1) as { init: { body: { reply: unknown } } }).init.body.reply;
    expect(reply).toEqual({ type: 'form', values: { regions: ['eu', 'us'] } });
  });

  test('answer sends exactly one reply, with the etag', async () => {
    const r = run({ 'v.yaml': 'region: eu\n' });
    const answer = async (options: VerbInvocation['options']) =>
      await r.verb('topic agenda answer <id>', ['A2'], options);
    expect(await answer({ etag: 'A2.v1' })).toBe(1);
    expect(r.err.at(-1)).toContain('exactly one reply');
    expect(await answer({ etag: 'A2.v1', reply: 'got-it', choice: 'now' })).toBe(1);
    expect(await answer({ reply: 'got-it' })).toBe(1);
    expect(r.err.at(-1)).toContain('--etag');
    expect(await answer({ etag: 'A2.v1', reply: 'nope' })).toBe(1);
    expect(r.err.at(-1)).toContain('--reply takes got-it');
    expect(await answer({ etag: 'A2.v1', reply: 'got-it' })).toBe(0);
    expect(await answer({ etag: 'A2.v1', choice: 'now', text: 'agreed' })).toBe(0);
    expect(await answer({ etag: 'A2.v1', later: '2099-01-01T00:00:00.000Z' })).toBe(0);
    expect(await answer({ etag: 'A2.v1', values: 'v.yaml' })).toBe(0);
    const bodies = r.calls
      .filter(call => call.route === 'POST /v1/agendas/:id/answer')
      .map(call => (call.init as { body: { reply: unknown } }).body.reply);
    expect(bodies).toEqual([
      { type: 'got-it' },
      { type: 'choice', choice: 'now', text: 'agreed' },
      { type: 'later', until: '2099-01-01T00:00:00.000Z' },
      { type: 'form', values: { region: 'eu' } },
    ]);
    expect(r.out.at(-1)).toBe('A2 answered');
    expect(await answer({ etag: 'bad', reply: 'got-it' })).toBe(1);
    expect(r.err.at(-1)).toContain('not a valid document');
  });
});

/** `fy agenda doc …`: the same five verbs under `fy agenda`, for when `fy topic` is off; each says the name it was run by. */
describe('fy agenda doc', () => {
  const put =
    'etag: A2.v1\nagenda:\n  title: A\n  topic: T1\n  premise: P\n  whereWeAre: W\n  rounds: [ { action: { type: got-it }, after: x } ]\n';

  test('runs the same calls as fy topic agenda and prints its own name in what it says', async () => {
    const r = run({ 'a.yaml': AGENDA_FILE, 'p.yaml': put });
    expect(await r.verb('agenda doc new', [], { file: 'a.yaml' })).toBe(0);
    expect(await r.verb('agenda doc show <id>', ['A2'], { yaml: true })).toBe(0);
    expect(r.out.at(-1)).toContain('fy agenda doc put A2 --file');
    expect(r.out.at(-1)).not.toContain('topic agenda');
    expect(await r.verb('agenda doc put <id>', ['A2'], { file: 'p.yaml' })).toBe(0);
    expect(r.calls.map(call => call.route)).toEqual(['POST /v1/agendas', 'GET /v1/agendas/:id', 'PUT /v1/agendas/:id']);
  });

  test('its refusals name the home, and the old name still says the old name', async () => {
    const home = run({ 'p.yaml': 'etag: A2.v1\nagenda: { title: A }\n' });
    expect(await home.verb('agenda doc put <id>', ['A2'], { file: 'p.yaml' })).toBe(1);
    expect(await home.verb('agenda doc put <id>', ['A2'], {})).toBe(1);
    expect(home.err.join('\n')).toContain('agenda doc put A2 --file <path | ->');
    const noEtag = run({ 'h.yaml': 'agenda: { title: A }\n' });
    expect(await noEtag.verb('agenda doc put <id>', ['A2'], { file: 'h.yaml' })).toBe(1);
    expect(noEtag.err.join('\n')).toContain('fy agenda doc show A2 --yaml');
    const old = run({ 'h.yaml': 'agenda: { title: A }\n' });
    expect(await old.verb('topic agenda put <id>', ['A2'], { file: 'h.yaml' })).toBe(1);
    expect(old.err.join('\n')).toContain('fy topic agenda show A2 --yaml');
  });

  test('answer asks for what it needs by the home name', async () => {
    const r = run();
    expect(await r.verb('agenda doc answer <id>', ['A2'], { reply: 'got-it' })).toBe(1);
    expect(r.err.at(-1)).toContain('the one `fy agenda doc show` printed');
    expect(await r.verb('agenda doc answer <id>', ['A2'], { reply: 'got-it', etag: 'A2.v1' })).toBe(0);
    expect(r.calls.at(-1)?.route).toBe('POST /v1/agendas/:id/answer');
  });
});

describe('the verbs of the two objects and the plugins that own them', () => {
  const verbs = manifest.actions?.cli ?? [];
  const named = (line: string) => verbs.find(each => each.verb === line);

  test('the topic verbs are Topics own: Asks declares none of them, nor the list by topic', () => {
    for (const line of [
      'topic new',
      'topic show <id>',
      'topic put <id>',
      'topic ls',
      'topic items <id>',
      'topic autonomy <id> <value>',
      'topic pin <id> <text>',
      'topic unpin <id> <pin-id>',
      'topic agenda ls',
    ])
      expect(named(line), line).toBeUndefined();
  });

  test('both names belong to Agenda and are the same verb; the list by topic has no home', () => {
    for (const rest of ['new', 'show <id>', 'put <id>', 'answer <id>']) {
      const old = named(`topic agenda ${rest}`);
      const home = named(`agenda doc ${rest}`);
      // with the Agenda off both names say so and raise nothing, whatever Topics does (a verb names ONE plugin: Agenda is the worse one to lose)
      expect(old?.withPlugin, rest).toBe('agenda');
      expect(home?.withPlugin, rest).toBe('agenda');
      expect(
        home?.options?.map(option => option.flag),
        rest,
      ).toEqual(old?.options?.map(option => option.flag));
      // the home speaks of no topic and does not name the other spelling
      expect(JSON.stringify(home), rest).not.toMatch(/topic/iu);
    }
  });

  test('a list goes by topic: it has no home under fy agenda doc', () => {
    expect(named('agenda doc ls')).toBeUndefined();
  });
});

describe('fy topic show --changes', () => {
  const PREVIOUS = {
    id: 'A1',
    etag: 'A1.v1',
    of: 'A1.v2',
    at: '2026-12-18T10:00:00.000Z',
    topic: { title: 'T', premise: 'Old premise', context: '', tabs: [] },
  };

  test('does the same for an agenda', async () => {
    const previous = {
      id: 'A2',
      etag: 'A2.v1',
      of: 'A2.v2',
      at: PREVIOUS.at,
      agenda: { ...AGENDA_READ.agenda, whereWeAre: 'Before' },
    };
    const r = run(
      {},
      {
        'GET /v1/agendas/:id': { ...AGENDA_READ, etag: 'A2.v2', previous: { etag: 'A2.v1', at: PREVIOUS.at } },
        'GET /v1/agendas/:id/previous': previous,
      },
    );
    expect(await r.verb('topic agenda show <id>', ['A2'], { changes: true })).toBe(0);
    expect(r.out.join('\n')).toContain('## Where we are\n\n- Before\n\n+ W');
    const none = run();
    expect(await none.verb('topic agenda show <id>', ['A2'], { changes: true })).toBe(0);
    expect(none.out.join('\n')).toContain('has no earlier version');
  });

  test('agenda CLI reports a choice detail-only rewrite with both deployment targets', async () => {
    const body = (detail: string) => ({
      ...AGENDA_READ.agenda,
      rounds: [
        {
          after: 'Ship after approval.',
          action: {
            type: 'choice',
            options: [
              { id: 'ship', label: 'Ship', detail },
              { id: 'wait', label: 'Wait' },
            ],
            recommended: 'ship',
            why: 'Ready to deploy.',
          },
        },
      ],
    });
    const r = run(
      {},
      {
        'GET /v1/agendas/:id': { etag: 'A2.v2', previous: { at: PREVIOUS.at }, agenda: body('Deploy to production.') },
        'GET /v1/agendas/:id/previous': { of: 'A2.v2', at: PREVIOUS.at, agenda: body('Deploy to staging.') },
      },
    );
    expect(await r.verb('topic agenda show <id>', ['A2'], { changes: true })).toBe(0);
    expect(r.out.join('\n')).toContain('Deploy to staging.');
    expect(r.out.join('\n')).toContain('Deploy to production.');
    expect(r.out.join('\n')).not.toContain('nothing changed');
  });

  for (const kind of ['agenda'] as const) {
    const id = 'A2';
    const route = 'GET /v1/agendas/:id';
    const verb = 'topic agenda show <id>';
    const body = AGENDA_READ.agenda;

    test(`${verb}: a rewrite between the reads retries both and never compares v2 with itself`, async () => {
      let reads = 0;
      const r = run(
        {},
        {
          [route]: () => ({
            etag: `${id}.v${++reads === 1 ? 2 : 3}`,
            previous: { at: PREVIOUS.at },
            [kind]: { ...body, premise: reads === 1 ? 'Ship Tuesday' : 'Ship Wednesday' },
          }),
          [`${route}/previous`]: { of: `${id}.v3`, at: PREVIOUS.at, [kind]: { ...body, premise: 'Ship Tuesday' } },
        },
      );
      expect(await r.verb(verb, [id], { changes: true })).toBe(0);
      expect(r.calls.map(call => call.route)).toEqual([route, `${route}/previous`, route, `${route}/previous`]);
      expect(r.out.join('\n')).toContain('- Ship Tuesday\n\n+ Ship Wednesday');
      expect(r.out.join('\n')).not.toContain('nothing changed');
    });

    test(`${verb}: repeated rewrites stop after two pairs and ask to try again`, async () => {
      const r = run(
        {},
        {
          [route]: { etag: `${id}.v2`, previous: { at: PREVIOUS.at }, [kind]: body },
          [`${route}/previous`]: { of: `${id}.v3`, at: PREVIOUS.at, [kind]: body },
        },
      );
      expect(await r.verb(verb, [id], { changes: true })).toBe(1);
      expect(r.calls).toHaveLength(4);
      expect(r.out).toEqual([]);
      expect(r.err.join('\n')).toContain('is being rewritten right now, try again');
    });

    test(`${verb}: refuses malformed diff bodies at the read boundary`, async () => {
      const r = run(
        {},
        {
          [route]: { etag: `${id}.v2`, previous: { at: PREVIOUS.at }, [kind]: null },
          [`${route}/previous`]: { of: `${id}.v2`, at: PREVIOUS.at, [kind]: body },
        },
      );
      expect(await r.verb(verb, [id], { changes: true })).toBe(1);
      expect(r.out).toEqual([]);
    });
  }
});

describe('fy request', () => {
  const STACK = {
    rows: [
      {
        id: 'A7',
        title: 'Sign in again',
        topic: 'A1',
        expiresAt: '2026-12-20T09:00:00.000Z',
        default: 'deny',
        cause: 'other',
        waiting: 2,
        urgency: 1,
      },
      {
        id: 'A8',
        title: 'Disk is full',
        expiresAt: 'never',
        default: 'wait-for-reset',
        topic: 'A1',
        cause: 'disk-full',
        waiting: 0,
        urgency: 1,
      },
    ],
  };

  test('ls prints the stack, soonest first, and says when it is empty', async () => {
    const r = run({}, { 'GET /v1/requests': STACK });
    expect(await r.verb('request ls')).toBe(0);
    expect(r.out[0]).toBe(
      'A7  expires 2026-12-20T09:00:00.000Z, then deny  [other, 2 waiting]  Sign in again\nA8  never expires  [disk-full]  Disk is full',
    );
    const none = run({}, { 'GET /v1/requests': { rows: [] } });
    expect(await none.verb('request ls')).toBe(0);
    expect(none.out[0]).toBe('no open requests');
  });

  test('end sends the reason with a request id and says it ended', async () => {
    const r = run({}, { 'POST /v1/requests/:id/end': { ended: true } });
    expect(await r.verb('request end <id>', ['A7'], { reason: 'reset' })).toBe(0);
    expect(r.out[0]).toBe('A7 ended (reset)');
    expect(r.calls[0]?.route).toBe('POST /v1/requests/:id/end');
    expect(r.calls[0]?.init?.params).toEqual({ id: 'A7' });
    expect(r.calls[0]?.init?.body).toEqual({ reason: 'reset' });
    expect(r.calls[0]?.init?.headers?.['x-fy-request-id']).toBeDefined();
  });

  test('end that finds nothing to end says why and is no failure; a missing or unknown reason is refused before any call', async () => {
    const r = run(
      {},
      { 'POST /v1/requests/:id/end': { ended: false, reason: 'A7 is already closed: nothing was ended' } },
    );
    expect(await r.verb('request end <id>', ['A7'], { reason: 'cleared' })).toBe(0);
    expect(r.out[0]).toBe('A7 not ended: A7 is already closed: nothing was ended');
    expect(await r.verb('request end <id>', ['A7'], {})).toBe(1);
    expect(r.err.at(-1)).toBe('say why it ended: --reason reset | signed-in-elsewhere | resolved | cleared');
    expect(await r.verb('request end <id>', ['A7'], { reason: 'bored' })).toBe(1);
    expect(r.calls).toHaveLength(1);
  });
});

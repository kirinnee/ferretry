/**
 * The verbs a ferret raises and follows its own ask with (`fy agenda add|show|ls|done|dismiss`) are Asks' (core), so they
 * work with the Agenda plugin off: the same words as Agenda's owner-side ones, one implementation (Agenda's controller
 * extends this controller). Here only Asks' half is built: no Agenda, no Board.
 */
import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';
import manifest from '../../manifest.ts';
import { agentItem, snapshot } from './cli/fixtures.ts';

const BOARD = 'GET /v1/ferrets/:ferretId/agenda';
const ACT = 'POST /v1/ferrets/:ferretId/agenda';
const OPEN_ITEM = agentItem('A3', 'pick a relay', { title: 'Relay' });

function run(
  options: {
    readonly env?: Record<string, string>;
    readonly tty?: boolean;
    readonly answers?: Record<string, unknown>;
  } = {},
) {
  const calls: { route: string; init?: { params?: Record<string, string>; body?: unknown } }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const board = snapshot([OPEN_ITEM], { sessionId: 'f1' });
  const answers: Record<string, unknown> = {
    [BOARD]: board,
    [ACT]: board,
    'GET /v1/ferrets/:ferretId/agenda/:id': OPEN_ITEM,
    ...options.answers,
  };
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, ...(init === undefined ? {} : { init: init as never }) });
      return answers[route] as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: options.tty === true };
  const half = cli.build?.({
    manifest,
    client,
    io,
    env: options.env ?? { FY_SESSION_ID: 'f1' },
    readText: async () => '',
    clock: { now: () => ({}) as never, nowMs: () => Date.parse('2026-11-22T09:00:00.000Z') },
    ...(options.tty === true ? { confirm: async () => false } : {}),
  });
  if (half === undefined) throw new Error('missing CLI half');
  const verb = async (name: string, args: string[] = [], flags: VerbInvocation['options'] = {}) =>
    await (half.verbs as unknown as Record<string, (invocation: VerbInvocation) => Promise<number>>)[name]?.({
      args,
      options: flags,
    });
  const posted = () => calls.filter(call => call.route === ACT).map(call => call.init?.body as Record<string, unknown>);
  return { calls, out, err, verb, posted, half };
}

describe('the raise verbs, with the Agenda plugin off', () => {
  test('Asks declares every item verb and notify, and the half implements exactly those', () => {
    const declared = (manifest.actions?.cli ?? []).map(entry => entry.verb).sort();
    // The v4 verbs edit, rest, log, split, step, needs-info, discuss, surface and send-now are gone in 5.0.
    expect(declared).toHaveLength(29);
    expect(declared).toContain('notify');
    for (const gone of ['edit', 'rest', 'log', 'split', 'step', 'needs-info', 'discuss', 'surface', 'send-now'])
      expect(declared.filter(verb => verb.startsWith(`agenda ${gone}`))).toEqual([]);
    expect(declared).not.toContain('agenda open');
    expect(declared).not.toContain('agenda mode');
    expect(Object.keys(run().half.verbs).sort()).toEqual(declared);
  });

  test('fy agenda guide prints how to write for the owner, and asks the daemon nothing', async () => {
    const t = run();
    expect(await t.verb('agenda guide')).toBe(0);
    expect(t.out.join('')).toStartWith('# Writing for the owner');
    expect(t.calls).toEqual([]);
  });

  test('fy agenda add answers its old flags, and none at all, with the whole new command, exit 2, and writes nothing', async () => {
    for (const [args, flags] of [
      [
        ['Which', 'region?'],
        { title: 'Region', premise: ['The relay ships Friday'], context: ['Two regions are near'] },
      ],
      [['x'], { nonsense: true }],
      [[], {}],
    ] as const) {
      const t = run();
      expect(await t.verb('agenda add', [...args], flags as never)).toBe(2);
      expect(t.err.join('')).toContain("\nfy agenda add --file - <<'E'\ntype: ");
      expect(t.err.join('')).toContain('nothing was written');
      expect(t.calls.map(call => call.route)).toEqual(['GET /v1/agendas']);
    }
  });

  test('fy agenda ls, show, done and dismiss follow the ask on the same board', async () => {
    const t = run();
    expect(await t.verb('agenda ls')).toBe(0);
    expect(t.out.join('')).toContain('A3');
    expect(await t.verb('agenda show <id>', ['A3'])).toBe(0);
    expect(await t.verb('agenda done <id>', ['A3'], { note: 'shipped' })).toBe(0);
    expect(await t.verb('agenda dismiss <id>', ['A3'], { note: 'no longer needed' })).toBe(0);
    expect(t.posted().map(body => body.action)).toEqual(['resolve', 'dismiss']);
  });

  test('a person at a terminal is asked, and a ferret outside a session is told to name one', async () => {
    const asked = run({ tty: true });
    expect(await asked.verb('agenda ls')).toBe(0);
    const stray = run({ env: {} });
    expect(await stray.verb('agenda ls')).toBe(1);
    expect(stray.err.join('')).toContain('no session id');
  });

  test('a fy with no clock says so rather than guessing a time', async () => {
    const errors: string[] = [];
    const bare = cli.build?.({
      manifest,
      client: {
        call: async () => snapshot([], { sessionId: 'f1' }),
        subscribe: () => () => {},
      } as unknown as PluginClient,
      io: { out: () => {}, err: text => errors.push(text), isTty: false },
      env: { FY_SESSION_ID: 'f1' },
    });
    if (bare === undefined) throw new Error('missing CLI half');
    expect(
      await (bare.verbs as never as Record<string, (i: VerbInvocation) => Promise<number>>)['agenda ls']?.({
        args: [],
        options: {},
      }),
    ).toBe(1);
    expect(errors.join('')).toContain('no clock');
  });
});

describe('fy agenda merge', () => {
  const joined = {
    into: 'A3',
    joined: ['A7'],
    open: ['A9'],
    already: [],
    tabs: 1,
    notes: ['A note.'],
    undoUntil: '2027-01-28T06:00:00.000Z',
  };

  test('sends the items, the reason and --same to the item they go into, and says what closed, what stays and how to take it back', async () => {
    const t = run({ answers: { 'POST /v1/agendas/:id/merge': joined } });
    expect(await t.verb('agenda merge', ['A7', '^A9'], { into: 'A3', why: 'one subject', same: true })).toBe(0);
    const call = t.calls.find(each => each.route === 'POST /v1/agendas/:id/merge');
    expect(call?.init).toMatchObject({
      params: { id: 'A3' },
      body: { from: ['A7', 'A9'], why: 'one subject', same: true },
    });
    expect(t.out.join('')).toBe(
      [
        '^A7 joined into ^A3',
        '^A9 and ^A3 name each other now',
        'A note.',
        'take it back with: fy agenda merge --undo A7 (until Jan 27)',
        'take it back with: fy agenda merge --undo A9 (until Jan 27)',
        '',
      ].join('\n'),
    );
  });

  test('--undo takes it back; a call that names nothing, or a topic, says what to write and asks nothing', async () => {
    const t = run({ answers: { 'POST /v1/agendas/:id/unmerge': { undone: true, item: 'A7', from: 'A3', notes: [] } } });
    expect(await t.verb('agenda merge', [], { undo: 'A7' })).toBe(0);
    expect(t.out.join('')).toContain('^A7 stands on its own again');
    const wrong = run();
    expect(await wrong.verb('agenda merge', [], { into: 'A3' })).toBe(1);
    expect(await wrong.verb('agenda merge', ['T7'], { into: 'A3' })).toBe(1);
    expect(wrong.err.join('')).toContain('fy agenda merge A7 --into A3 --why');
    expect(wrong.err.join('')).toContain('fy topic merge joins topics');
    expect(wrong.calls).toEqual([]);
  });

  test('a call that finds everything joined says so, and an item without a number says what to write', async () => {
    const t = run({
      answers: { 'POST /v1/agendas/:id/merge': { ...joined, joined: [], open: [], already: ['A7'], notes: [] } },
    });
    expect(await t.verb('agenda merge', ['A7'], { into: 'A3', why: 'x' })).toBe(0);
    expect(t.out.join('')).toBe('nothing to join: ^A7\n');
    const wrong = run();
    expect(await wrong.verb('agenda merge', ['A7'], {})).toBe(1);
    expect(wrong.err.join('')).toContain('name the items and where they go');
  });

  test('fy agenda show names the item it goes together with', async () => {
    const t = run({ answers: { 'GET /v1/agendas/:id': { beside: ['A9'] } } });
    expect(await t.verb('agenda show <id>', ['A3'])).toBe(0);
    expect(t.out.join('')).toContain('^A3 goes together with ^A9');
  });

  test('fy agenda show says where a joined item went', async () => {
    const t = run({ answers: { 'GET /v1/agendas/:id': { joinedInto: 'A9' } } });
    expect(await t.verb('agenda show <id>', ['A3'])).toBe(0);
    expect(t.out.join('')).toContain('^A3 was joined into ^A9: write there. Take it back: fy agenda merge --undo A3');
  });
});

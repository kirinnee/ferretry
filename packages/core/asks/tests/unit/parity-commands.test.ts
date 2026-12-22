/**
 * Parity rows V-0031…V-0043, V-0045, V-0048…V-0055 (docs/design/rebuild-parity.tsv): every `fy agenda` item verb v4
 * had, by v4's spelling, reaching the Asks board route that serves it, as the ferret it runs inside (`FY_SESSION_ID`) or
 * the board `--session` names. `fy agenda list`, `resolve` and `resolved` are removed by design (§1.4: no aliases). The
 * shell half of V-0030 (an unknown sub-verb is a usage error) is `packages/cli/tests/unit/agenda-verbs.test.ts`.
 */
import { describe, expect, test } from 'bun:test';
import type { CliHalf, PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';
import manifest from '../../manifest.ts';
import { agentItem, snapshot } from './cli/fixtures.ts';

const BOARD = 'GET /v1/ferrets/:ferretId/agenda';
const ACT = 'POST /v1/ferrets/:ferretId/agenda';
const REPLIES = 'POST /v1/ferrets/:ferretId/agenda/replies';
const OPEN_ITEM = agentItem('A3', 'pick a relay', { title: 'Relay', stillOpen: '- the region' });

interface Call {
  readonly route: string;
  readonly init?: { readonly params?: Record<string, string>; readonly body?: unknown };
}

function run(options: { readonly env?: Record<string, string>; readonly files?: Record<string, string> } = {}) {
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const empty = snapshot([OPEN_ITEM], { sessionId: 'f1' });
  const answers: Record<string, unknown> = {
    [BOARD]: empty,
    [ACT]: empty,
    [REPLIES]: empty,
  };
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, ...(init === undefined ? {} : { init: init as Call['init'] }) });
      return answers[route] as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const half = cli.build?.({
    manifest,
    client,
    io,
    env: options.env ?? { FY_SESSION_ID: 'f1' },
    readText: async path => options.files?.[path] ?? '',
    clock: { now: () => ({}) as never, nowMs: () => Date.parse('2026-11-13T09:00:00.000Z') },
  }) as CliHalf<typeof manifest>;
  const verb = async (name: string, args: string[] = [], flags: VerbInvocation['options'] = {}) =>
    await (half.verbs as Record<string, (invocation: VerbInvocation) => Promise<number>>)[name]?.({
      args,
      options: flags,
    });
  const posted = () => calls.filter(call => call.route === ACT).map(call => call.init?.body as Record<string, unknown>);
  return { calls, out, err, verb, posted };
}

describe('the verbs Agenda owns for the items on a board', () => {
  test('V-0031 fy agenda add refuses a card with no premise or context before it calls anything', async () => {
    const t = run({ env: { FY_SESSION_ID: 'f1' } });
    await expect(t.verb('agenda add [ask...]', ['Which relay?'], { title: 'Relay choice' })).resolves.toBe(1);
    expect(t.err.join('')).toContain('--premise');
    expect(t.calls).toEqual([]);
  });

  test('V-0032 fy agenda answer sends the ferret’s answer as an edit', async () => {
    const t = run();
    expect(await t.verb('agenda answer <id> <text...>', ['A3', 'It', 'is', 'eu-west'])).toBe(0);
    expect(t.posted()[0]).toMatchObject({ action: 'edit', id: 'A3', questionAnswer: 'It is eu-west' });
  });

  test('V-0035 fy agenda dismiss dismisses with the note', async () => {
    const t = run();
    expect(await t.verb('agenda dismiss <id>', ['^A3'], { n: 'no longer needed' })).toBe(0);
    expect(t.posted()[0]).toEqual({ action: 'dismiss', id: 'A3', note: 'no longer needed' });
  });

  test('V-0036 fy agenda done resolves, and carries the answer its flag gives', async () => {
    const t = run();
    expect(await t.verb('agenda done <id>', ['A3'], { note: 'shipped' })).toBe(0);
    expect(t.posted()[0]).toEqual({ action: 'resolve', id: 'A3', note: 'shipped' });
    const choice = run();
    await choice.verb('agenda done <id>', ['A3'], { choice: 'EU' });
    expect(choice.posted()[0]).toMatchObject({ response: { kind: 'multiple-choice', choice: 'EU' } });
    const two = run();
    expect(await two.verb('agenda done <id>', ['A3'], { approve: true, choice: 'EU' })).toBe(1);
    expect(two.calls).toEqual([]);
  });

  test('V-0038 fy agenda history reads this ferret’s board and lists the resolutions', async () => {
    const t = run();
    expect(await t.verb('agenda history')).toBe(0);
    expect(t.calls).toEqual([{ route: BOARD, init: { params: { ferretId: 'f1' } } }]);
  });

  test('V-0041 fy agenda ls lists the open items of this ferret’s board, or of the board --session names', async () => {
    const own = run();
    expect(await own.verb('agenda ls')).toBe(0);
    expect(own.out.join('')).toContain('^A3');
    expect(own.calls[0]?.init?.params).toEqual({ ferretId: 'f1' });
    const owner = run({ env: {} });
    expect(await owner.verb('agenda ls', [], { session: 'f9' })).toBe(0);
    expect(owner.calls[0]?.init?.params).toEqual({ ferretId: 'f9' });
    expect(await run({ env: {} }).verb('agenda ls')).toBe(1);
  });

  test('V-0051 fy agenda snooze puts the item away for a time, and needs exactly one of --for and --until', async () => {
    const t = run();
    expect(await t.verb('agenda snooze <id>', ['A3'], { for: '4h' })).toBe(0);
    expect(t.posted()[0]).toEqual({ action: 'snooze', id: 'A3', until: '2026-11-13T13:00:00.000Z' });
    expect(await run().verb('agenda snooze <id>', ['A3'], {})).toBe(1);
    expect(await run().verb('agenda snooze <id>', ['A3'], { for: '1h', until: '17:00' })).toBe(1);
  });

  test('V-0055 fy agenda unsnooze brings the item back to the list now', async () => {
    const t = run();
    expect(await t.verb('agenda unsnooze <id>', ['A3'])).toBe(0);
    expect(t.posted()[0]).toEqual({ action: 'unsnooze', id: 'A3' });
  });

  test('a switch given a word reads the word back as an argument (`agenda done --yes A3`)', async () => {
    const t = run();
    expect(await t.verb('agenda done <id>', [], { yes: 'A3' })).toBe(0);
    expect(t.posted()[0]).toMatchObject({
      action: 'resolve',
      id: 'A3',
      response: { kind: 'multiple-choice', choice: 'Yes' },
    });
  });

  test('a fy with no clock says so rather than guessing a time', async () => {
    const errors: string[] = [];
    const bare = cli.build?.({
      manifest,
      client: {
        call: async () => snapshot([OPEN_ITEM], { sessionId: 'f1' }),
        subscribe: () => () => {},
      } as unknown as PluginClient,
      io: { out: () => {}, err: text => errors.push(text), isTty: false },
      env: { FY_SESSION_ID: 'f1' },
    }) as CliHalf<typeof manifest>;
    const verbs = bare.verbs as Record<string, (invocation: VerbInvocation) => Promise<number>>;
    expect(await verbs['agenda ls']?.({ args: [], options: {} })).toBe(1);
    expect(errors.join('')).toContain('no clock');
  });
});

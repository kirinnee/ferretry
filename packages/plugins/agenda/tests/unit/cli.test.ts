import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';
import { renderOpen } from '../../cli/lib/render.ts';

type Call = { route: string; init?: Parameters<PluginClient['call']>[1] };

function world(
  answers: Record<string, unknown>,
  terminal?: { readonly confirm: (question: string) => Promise<boolean> },
) {
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init?: Call['init']) => {
      calls.push({ route, ...(init === undefined ? {} : { init }) });
      const answer = answers[route];
      return typeof answer === 'function' ? (answer as (init?: Call['init']) => unknown)(init) : answer;
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const io: TerminalIo = {
    out: text => void out.push(text),
    err: text => void err.push(text),
    isTty: terminal !== undefined,
  };
  const half = cli.build?.({ manifest: cli.manifest, client, io, ...(terminal === undefined ? {} : terminal) });
  if (half === undefined) throw new Error('missing CLI half');
  const verb = (line: string, invocation: Partial<VerbInvocation> = {}) =>
    (half.verbs as Record<string, (i: VerbInvocation) => Promise<number>>)[line]?.({
      args: [],
      options: {},
      ...invocation,
    }) as Promise<number>;
  return { verb, calls, out, err };
}

const summary = (id: string, subject: string) => ({
  id,
  subject,
  kind: 'task',
  source: 'question',
  sourceRef: null,
  why: 'Ready',
  howToResolve: 'Choose',
  waitingSince: '2026-11-07T12:00:00.000Z',
  raisedBy: 'daemon',
  raisedBySession: null,
  raisedByName: null,
});

describe('fy agenda', () => {
  const page = { sessions: [{ sessionId: 'f1', items: [summary('A1', 'Pick a colour')] }] };

  test('prints each ferret with its asks, and says when nothing waits', async () => {
    const w = world({ 'GET /v1/agenda/open': page });
    expect(await w.verb('agenda')).toBe(0);
    expect(w.out.join('')).toContain('^A1 [task] Pick a colour');
    expect(renderOpen({ sessions: [] })).toBe('Nothing is waiting on you.');
  });

  test('follows every page for `agenda` and one page for `agenda open`', async () => {
    let served = 0;
    const answers = {
      'GET /v1/agenda/open': () =>
        ++served === 1 ? { ...page, next: 'f1' } : { sessions: [{ sessionId: 'f2', items: [summary('A1', 'Two')] }] },
    };
    const all = world(answers);
    await all.verb('agenda');
    expect(all.calls).toHaveLength(2);
    expect(all.out.join('')).toContain('f2');
    served = 0;
    const one = world(answers);
    await one.verb('agenda open');
    expect(one.calls).toHaveLength(1);
    expect(one.out.join('')).toContain('--after f1');
  });

  test('refuses a limit that is not a whole number', async () => {
    const w = world({});
    expect(await w.verb('agenda open', { options: { limit: 'many' } })).toBe(1);
  });
});

describe('fy agenda mode and clear', () => {
  test('reads and switches the mode of a named ferret', async () => {
    const w = world({
      'GET /v1/ferrets/:ferretId/agenda-mode': { enabled: false, restartRequired: false, note: 'Agenda mode is off.' },
      'PATCH /v1/ferrets/:ferretId/agenda-mode': { enabled: true, note: 'takes effect at the next launch' },
    });
    await w.verb('agenda mode', { options: { ferret: 'f1' } });
    await w.verb('agenda mode', { args: ['on'], options: { ferret: 'f1' } });
    expect(w.out.join('')).toContain('Agenda mode is off.');
    expect(w.out.join('')).toContain('Agenda mode is now on.');
    expect(w.calls[1]?.init?.body).toEqual({ enabled: true });
    expect(await w.verb('agenda mode', { args: ['maybe'], options: { ferret: 'f1' } })).toBe(1);
  });

  test('counts first, goes ahead only with --yes, and a dry run changes nothing', async () => {
    const answers = { 'POST /v1/agenda/clear-agents': { cleared: 3, ferrets: 2 } };
    const refused = world(answers);
    expect(await refused.verb('agenda clear', { options: { agents: true } })).toBe(1);
    expect(refused.err.join('')).toContain('re-run with --yes');
    expect(refused.calls).toHaveLength(1);
    const dry = world(answers);
    expect(await dry.verb('agenda clear', { options: { agents: true, 'dry-run': true } })).toBe(0);
    expect(dry.out.join('')).toContain('would clear 3 open asks on 2 agent ferrets');
    const done = world(answers);
    expect(await done.verb('agenda clear', { options: { agents: true, yes: true } })).toBe(0);
    expect(done.calls.at(-1)?.init?.body).toEqual({});
    expect(done.out.join('')).toContain('cleared 3 open asks on 2 agent ferrets');
    expect(await world(answers).verb('agenda clear')).toBe(1);
  });
});

describe('fy agenda clear: it says so when it cleared less than it listed', () => {
  const route = 'POST /v1/agenda/clear-agents';
  /** A daemon that lists `found` on the dry run and then clears `went`. */
  const answering = (found: { cleared: number; ferrets: number }, went: { cleared: number; ferrets: number }) => ({
    [route]: (init?: Call['init']) =>
      (init?.body as { dryRun?: boolean } | undefined)?.dryRun === true ? found : went,
  });

  test('exits 1 and names both counts when fewer went than the dry run listed', async () => {
    const w = world(answering({ cleared: 1, ferrets: 1 }, { cleared: 0, ferrets: 0 }));
    expect(await w.verb('agenda clear', { options: { agents: true, yes: true } })).toBe(1);
    expect(w.err.join('')).toContain(
      'only 0 open asks on 0 agent ferrets were cleared, of the 1 open ask on 1 agent ferret',
    );
  });

  test('exits 0 only when every listed ask went', async () => {
    const w = world(answering({ cleared: 2, ferrets: 1 }, { cleared: 2, ferrets: 1 }));
    expect(await w.verb('agenda clear', { options: { agents: true, yes: true } })).toBe(0);
  });

  test('asks at a terminal instead of refusing, goes on a yes and stops on a no', async () => {
    const asked: string[] = [];
    const yes = world(answering({ cleared: 2, ferrets: 1 }, { cleared: 2, ferrets: 1 }), {
      confirm: async question => {
        asked.push(question);
        return true;
      },
    });
    expect(await yes.verb('agenda clear', { options: { agents: true } })).toBe(0);
    expect(asked).toEqual(['Dismiss 2 open asks on 1 agent ferret? [y/N]']);
    expect(yes.out.join('')).toContain('cleared 2 open asks on 1 agent ferret');
    const no = world(answering({ cleared: 2, ferrets: 1 }, { cleared: 2, ferrets: 1 }), { confirm: async () => false });
    expect(await no.verb('agenda clear', { options: { agents: true } })).toBe(0);
    expect(no.out.join('')).toContain('Nothing was cleared.');
    expect(
      no.calls.filter(call => (call.init?.body as { dryRun?: boolean } | undefined)?.dryRun !== true),
    ).toHaveLength(0);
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
    const t = world({ 'POST /v1/agendas/:id/merge': joined });
    expect(
      await t.verb('agenda merge', { args: ['A7', '^A9'], options: { into: 'A3', why: 'one subject', same: true } }),
    ).toBe(0);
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
    const t = world({ 'POST /v1/agendas/:id/unmerge': { undone: true, item: 'A7', from: 'A3', notes: [] } });
    expect(await t.verb('agenda merge', { args: [], options: { undo: 'A7' } })).toBe(0);
    expect(t.out.join('')).toContain('^A7 stands on its own again');
    // The Undo of a lead's close names the item alone: it is open again, not "before" another one.
    const closed = world({
      'POST /v1/agendas/:id/unmerge': {
        undone: true,
        item: 'A7',
        from: 'A7',
        notes: ['^A9 is open too: join it again with fy agenda merge A9 --into A7 --same'],
      },
    });
    expect(await closed.verb('agenda merge', { args: [], options: { undo: 'A7' } })).toBe(0);
    expect(closed.out.join('')).toBe(
      '^A7 is open again, as it was before it was closed\n^A9 is open too: join it again with fy agenda merge A9 --into A7 --same\n',
    );
    const wrong = world({});
    expect(await wrong.verb('agenda merge', { args: [], options: { into: 'A3' } })).toBe(1);
    expect(await wrong.verb('agenda merge', { args: ['T7'], options: { into: 'A3' } })).toBe(1);
    expect(wrong.err.join('')).toContain('fy agenda merge A7 --into A3 --why');
    expect(wrong.err.join('')).toContain('fy topic merge joins topics');
    expect(wrong.calls).toEqual([]);
  });

  test('a call that finds everything joined says so, and an item without a number says what to write', async () => {
    const t = world({
      'POST /v1/agendas/:id/merge': { ...joined, joined: [], open: [], already: ['A7'], notes: [] },
    });
    expect(await t.verb('agenda merge', { args: ['A7'], options: { into: 'A3', why: 'x' } })).toBe(0);
    expect(t.out.join('')).toBe('nothing to join: ^A7\n');
    // A reason names the number itself: it is not said twice.
    const tied = world({
      'POST /v1/agendas/:id/merge': {
        ...joined,
        joined: [],
        open: [],
        already: ['A7'],
        notes: ['^A7 is not answered yet'],
      },
    });
    expect(await tied.verb('agenda merge', { args: ['A7'], options: { into: 'A3', why: 'x' } })).toBe(0);
    expect(tied.out.join('')).toBe('nothing to join\n^A7 is not answered yet\n');
    const wrong = world({});
    expect(await wrong.verb('agenda merge', { args: ['A7'], options: {} })).toBe(1);
    expect(wrong.err.join('')).toContain('name the items and where they go');
  });
});

describe('fy agenda reply', () => {
  test('sends the words to the item and says the item is back with the owner as it was', async () => {
    const t = world({ 'POST /v1/agendas/:id/reply': { etag: 'A3.v4' } });
    expect(await t.verb('agenda reply', { args: ['^A3', 'The', 'long', 'way', 'is', 'safer.'] })).toBe(0);
    const call = t.calls.find(each => each.route === 'POST /v1/agendas/:id/reply');
    expect(call?.init).toMatchObject({ params: { id: 'A3' }, body: { text: 'The long way is safer.' } });
    expect(t.out.join('')).toContain('your answer is on ^A3');
  });

  test('when one more question of theirs is open it names it and asks for one line with the same command', async () => {
    const t = world({ 'POST /v1/agendas/:id/reply': { etag: 'A3.v4', open: 'Is it wooden?' } });
    expect(await t.verb('agenda reply', { args: ['^A3', 'Tall.'] })).toBe(0);
    expect(t.out.join('')).toContain('one more question of theirs is open: "Is it wooden?". Answered already?');
  });

  test('a call with no item, a wrong number or no words says what to write and sends nothing', async () => {
    const t = world({});
    expect(await t.verb('agenda reply', { args: [] })).toBe(1);
    expect(await t.verb('agenda reply', { args: ['A3'] })).toBe(1);
    expect(await t.verb('agenda reply', { args: ['T7', 'words'] })).toBe(1);
    expect(t.err.join('')).toContain('fy agenda reply ^A3 "<your answer');
    expect(t.calls).toEqual([]);
  });
});

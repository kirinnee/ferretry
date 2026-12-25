import { describe, expect, it } from 'bun:test';
import { PASSED_ON } from '@ferretry/core-vault/contract';
import type { OwnerReachView } from '@ferretry/core-vault/contract';
import type { Op } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import { SurfaceControl } from '../../../daemon/lib/agent-tools/control.ts';
import {
  type TerminalToolCall,
  type TerminalToolPorts,
  TerminalToolService,
} from '../../../daemon/lib/agent-tools/service.ts';
import type { AgentToolCaller, RecordedSurfaceEvent } from '../../../daemon/lib/agent-tools/types.ts';
import { TerminalMountError } from '../../../daemon/lib/runtime/mounts/refusals.ts';

const SESSION = 'f-1';
const AT = '2026-11-07T10:00:00.000Z';
const agent: AgentToolCaller = { kind: 'agent', sessionId: SESSION, name: 'Hadi' };
const person: AgentToolCaller = { kind: 'person', sessionId: SESSION };

interface Row {
  id: string;
  name?: string;
  title: string;
  openedBy?: { by: 'agent'; sessionId: string } | { by: 'local' };
}

/** The tool service over in-memory terminals, a real control book, and an act runner a test can make refuse. */
function world(
  options: {
    rows?: Row[];
    refuse?: 'quarantined' | 'held' | 'input_pending' | 'target_gone' | 'hold_unavailable';
    history?: RecordedSurfaceEvent[];
    publishFails?: boolean;
    raiseInput?: TerminalToolPorts['raiseInput'] | 'none';
    raisePhoneApproval?: TerminalToolPorts['raisePhoneApproval'] | 'none';
    screens?: string[];
    /** What the one rule says of the ferret: the owner's own (the default), a ferret by itself, or no answer at all. */
    reach?: OwnerReachView | 'unreadable' | 'throws' | 'no-port';
    /** Ferretry's own item for a ferret with nobody above: it works (the default) or fails. */
    pass?: 'fails';
    foreground?: () => Promise<string>;
    /** Which ferret a lead means by `helper`; absent: the machine offers none. */
    helperOf?: TerminalToolPorts['helperOf'];
    /** The terminals each session has (the helper's own), by session; absent: the same rows for every session. */
    rowsBySession?: Record<string, Row[]>;
  } = {},
) {
  const rows: Row[] = options.rows ?? [];
  const published: { type: string; data: unknown }[] = [];
  const written: string[] = [];
  const asked: string[] = [];
  const listed: string[] = [];
  const passedOn: { ferret: string; question: string }[] = [];
  const raisedFor: { ferret: string; askedBy: string | undefined }[] = [];
  const screens = [...(options.screens ?? ['$ '])];
  let now = 1_000_000;
  let historyReads = 0;
  const control = new SurfaceControl(
    {
      publish: async (_session, type, data) => {
        if (options.publishFails === true) throw new Error('journal is full');
        published.push({ type, data });
      },
      history: async () => {
        historyReads += 1;
        return options.history ?? [];
      },
    },
    { now: () => now },
  );
  const ports: TerminalToolPorts = {
    terminals: {
      list: async (session: string) => {
        listed.push(session);
        return { terminals: options.rowsBySession?.[session] ?? rows, slots: 0 } as never;
      },
      create: async (_session, input, openedBy) => {
        const row: Row = {
          id: `t-${rows.length + 1}`,
          name: input.name,
          title: input.name ?? 'terminal',
          openedBy: openedBy as never,
        };
        rows.push(row);
        return row as never;
      },
      write: async (_s, _id, bytes) => {
        written.push(new TextDecoder().decode(bytes));
      },
      text: async () => (screens.length > 1 ? screens.shift() : screens[0]) ?? '',
      foreground: options.foreground ?? (async () => 'bash'),
      close: async (_s, id) => {
        rows.splice(
          rows.findIndex(row => row.id === id),
          1,
        );
      },
    },
    control,
    act: async (_id, _op: Op, fn) =>
      options.refuse === undefined ? ok(await fn()) : err({ refused: options.refuse } as never),
    read: async fn => fn({ text: (value: string) => value.replaceAll('hunter2', '***') } as never),
    clock: { now: () => now },
    sleep: async ms => {
      now += ms;
    },
    ...(options.reach === 'no-port'
      ? {}
      : {
          ownerReach: async (ferret: string) => {
            asked.push(ferret);
            if (options.reach === 'throws') throw new Error('directory down');
            return options.reach === 'unreadable' || options.reach === 'no-port'
              ? undefined
              : (options.reach ?? { allowed: true as const });
          },
        }),
    passToOwner: async (ferret: string, question: string) => {
      if (options.pass === 'fails') throw new Error('the agenda is paused');
      passedOn.push({ ferret, question });
    },
    ...(options.helperOf === undefined ? {} : { helperOf: options.helperOf }),
    ...(options.raiseInput === 'none'
      ? {}
      : {
          raiseInput: async (
            ferret: string,
            raise: Parameters<NonNullable<TerminalToolPorts['raiseInput']>>[1],
            askedBy?: string,
          ) => {
            raisedFor.push({ ferret, askedBy });
            const inner = options.raiseInput as TerminalToolPorts['raiseInput'] | undefined;
            return await (inner ?? (async () => ok('r-1' as never)))(ferret, raise, askedBy);
          },
        }),
    ...(options.raisePhoneApproval === 'none'
      ? {}
      : {
          raisePhoneApproval:
            options.raisePhoneApproval ?? (async () => ok({ id: `pa_${'1'.repeat(24)}`, state: 'waiting' as const })),
        }),
  };
  const service = new TerminalToolService(ports);
  return {
    service,
    control,
    rows,
    published,
    written,
    asked,
    listed,
    passedOn,
    raisedFor,
    historyReads: () => historyReads,
    advance: (ms: number) => (now += ms),
  };
}

const mine: Row = { id: 't-1', name: 'dev', title: 'dev', openedBy: { by: 'agent', sessionId: SESSION } };
const theirs: Row = { id: 't-2', name: 'logs', title: 'logs', openedBy: { by: 'local' } };

const refusalOf = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error('expected a refusal');
};

describe('listing terminals', () => {
  it('says there are none, and then names each, a person seeing every one', async () => {
    const empty = world();
    expect((await empty.service.call(agent, { tool: 'terminal.list' })).summary).toBe(
      'No terminals are open for you in this session.',
    );
    const full = world({ rows: [mine, theirs] });
    const listed = await full.service.call(person, { tool: 'terminal.list' });
    expect(listed.summary).toBe('2 terminals: %terminal:dev, %terminal:logs.');
    expect(listed.surfaces).toEqual([
      { id: 't-1', name: 'dev', title: 'dev' },
      { id: 't-2', name: 'logs', title: 'logs' },
    ]);
  });

  it('shows an agent only the terminals it may use: its own, or one a person handed over', async () => {
    const w = world({ rows: [mine, theirs, { id: 't-3', title: 'bare' }] });
    const first = await w.service.call(agent, { tool: 'terminal.list' });
    expect(first.surfaces).toEqual([{ id: 't-1', name: 'dev', title: 'dev', available: true }]);
    expect(first.summary).toBe('1 terminal: %terminal:dev.');
    await w.service.control(SESSION, { action: 'handover', key: 'logs' }, { by: 'local' });
    const second = await w.service.call(agent, { tool: 'terminal.list' });
    expect(second.surfaces?.map(row => row.name)).toEqual(['dev', 'logs']);
  });
});

describe('opening a terminal', () => {
  it('starts the command and announces the terminal and the ask to the owner', async () => {
    const w = world();
    const opened = await w.service.call(agent, {
      tool: 'terminal.open',
      name: 'dev',
      command: 'bun test',
      askOwner: 'sign in',
    });
    expect(opened.summary).toBe(
      'Opened %terminal:dev and started the command and asked the owner to take over (wait for them).',
    );
    expect(w.written).toEqual(['bun test\r']);
    expect(w.published.map(event => event.type)).toEqual(['surface.driving', 'surface.opened', 'surface.asked']);
  });

  it('records a person’s open under who they are, and announces nothing', async () => {
    const w = world();
    await w.service.call({ ...person, openedBy: { by: 'local' } }, { tool: 'terminal.open', name: 'dev' });
    expect(w.rows[0]?.openedBy).toEqual({ by: 'local' });
    expect(w.published).toEqual([]);
  });

  it('does not fail an open when the journal cannot take its courtesy events, but does for an explicit ask', async () => {
    const w = world({ publishFails: true });
    const opened = await w.service.call(agent, { tool: 'terminal.open', name: 'dev', askOwner: true });
    expect(opened.summary).toContain('Opened %terminal:dev');
    const failed = await refusalOf(w.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev' }));
    expect(failed.message).toBe('journal is full');
  });
});

describe('the tools that need a terminal', () => {
  it('refuses a terminal that is not in the ferret, with the way to find one', async () => {
    const w = world();
    const refused = await refusalOf(w.service.call(agent, { tool: 'terminal.read', name: 'nope' }));
    expect(refused.code).toBe('not_found');
    expect(refused.message).toContain('There is no %terminal:nope in this session. List them with terminal.list');
  });

  it('refuses an agent a terminal that is a person’s, until they hand it over', async () => {
    const w = world({ rows: [theirs] });
    const refused = await refusalOf(w.service.call(agent, { tool: 'terminal.send', name: 'logs', text: 'x' }));
    expect(refused.code).toBe('forbidden');
    expect(refused.message).toContain("is a person's, not yours");
    await w.service.control(SESSION, { action: 'handover', key: 'logs' }, { by: 'human', deviceId: 'phone' });
    expect(
      (await w.service.call(agent, { tool: 'terminal.send', name: 'logs', text: 'x', keys: ['enter'] })).summary,
    ).toBe('Sent 1 character and 1 key to %terminal:logs.');
  });

  it('refuses an agent a terminal a person has taken over, and lets it back in after the hand back', async () => {
    const w = world({ rows: [mine] });
    const view = await w.service.control(SESSION, { action: 'takeover', key: 'dev' }, { by: 'local' });
    expect(view.takeovers).toHaveLength(1);
    const refused = await refusalOf(w.service.call(agent, { tool: 'terminal.read', name: 'dev' }));
    expect(refused.code).toBe('taken_over');
    expect(refused.message).toBe('A person has taken over %terminal:dev; wait or ask them.');
    expect((await w.service.call(person, { tool: 'terminal.read', name: 'dev' })).output).toBe('$ ');
    const back = await w.service.control(SESSION, { action: 'handback', key: 'dev' }, { by: 'local' });
    expect(back.takeovers).toEqual([]);
    expect((await w.service.call(agent, { tool: 'terminal.read', name: 'dev' })).summary).toContain('The last');
  });

  it('answers a control change on a terminal that is not there in the terminals’ own words', async () => {
    const w = world();
    const refused = await refusalOf(w.service.control(SESSION, { action: 'takeover', key: 'nope' }, { by: 'local' }));
    expect(refused.code).toBe('not_found');
  });

  it('only lets an agent hand a terminal to its owner or ask for a value', async () => {
    const w = world({ rows: [mine] });
    const ask = await refusalOf(w.service.call(person, { tool: 'terminal.ask_owner', name: 'dev' }));
    expect([ask.code, ask.message]).toEqual([
      'bad_request',
      'Only an agent hands a surface to its owner; you already have it.',
    ]);
    const input = await refusalOf(
      w.service.call(person, { tool: 'terminal.request_input', name: 'dev', raise: {} as never }),
    );
    expect(input.message).toBe('Only an agent asks its owner for a value; you already have the terminal.');
  });

  it('refuses a request for input on a machine that cannot raise one, and passes a refusal on', async () => {
    const none = world({ rows: [mine], raiseInput: 'none' });
    const unavailable = await refusalOf(
      none.service.call(agent, { tool: 'terminal.request_input', name: 'dev', raise: {} as never }),
    );
    expect([unavailable.code, unavailable.message]).toEqual([
      'unavailable',
      'Input requests are not available on this machine.',
    ]);
    const conflict = world({ rows: [mine], raiseInput: async () => err('another card is open') });
    const refused = await refusalOf(
      conflict.service.call(agent, { tool: 'terminal.request_input', name: 'dev', raise: {} as never }),
    );
    expect([refused.code, refused.message]).toEqual(['conflict', 'another card is open']);
    const raised = world({ rows: [mine] });
    const answer = await raised.service.call(agent, {
      tool: 'terminal.request_input',
      name: 'dev',
      raise: {} as never,
    });
    expect(answer.input).toEqual({ id: 'r-1' });
    expect(answer.summary).toContain('^r-1');
  });

  it('B14 raises a phone approval for the terminal this session has, and tells the ferret to wait, never a number', async () => {
    const asks: unknown[] = [];
    const w = world({
      rows: [mine],
      raisePhoneApproval: async (ferret, ask) => {
        asks.push({ ferret, ask });
        return ok({ id: `pa_${'1'.repeat(24)}`, state: 'waiting' as const });
      },
    });
    const answer = await w.service.call(agent, { tool: 'terminal.request_push', name: 'dev', ask: { factor: 'push' } });
    expect(asks).toEqual([{ ferret: SESSION, ask: { factor: 'push', target: { kind: 'terminal', key: 'dev' } } }]);
    expect(answer.summary).toContain(`pa_${'1'.repeat(24)}`);
    expect(answer.summary).toContain('%terminal:dev');
  });

  it('B14 refuses a phone approval from a person, with no service, for a terminal that is not there, and passes a refusal on', async () => {
    const person_ = await refusalOf(
      world({ rows: [mine] }).service.call(person, { tool: 'terminal.request_push', name: 'dev', ask: {} }),
    );
    expect(person_.code).toBe('bad_request');
    const none = await refusalOf(
      world({ rows: [mine], raisePhoneApproval: 'none' }).service.call(agent, {
        tool: 'terminal.request_push',
        name: 'dev',
        ask: {},
      }),
    );
    expect([none.code, none.message]).toEqual([
      'unavailable',
      'Approving a sign-in on the phone is not available on this machine.',
    ]);
    const gone = await refusalOf(
      world({ rows: [mine] }).service.call(agent, { tool: 'terminal.request_push', name: 'nope', ask: {} }),
    );
    expect(gone.code).toBe('not_found');
    const refused = await refusalOf(
      world({ rows: [mine], raisePhoneApproval: async () => err('no sign-in is saved for that') }).service.call(agent, {
        tool: 'terminal.request_push',
        name: 'dev',
        ask: {},
      }),
    );
    expect([refused.code, refused.message]).toEqual(['conflict', 'no sign-in is saved for that']);
  });

  it('closes a terminal and forgets what stood about it', async () => {
    const w = world({ rows: [mine] });
    await w.service.control(SESSION, { action: 'handover', key: 'dev' }, { by: 'local' });
    expect((await w.service.call(agent, { tool: 'terminal.close', name: 'dev' })).summary).toBe(
      'Closed %terminal:dev.',
    );
    expect(w.rows).toEqual([]);
    expect((await w.control.view(SESSION, 'terminal')).handed).toEqual([]);
  });
});

describe('when a hold refuses the act', () => {
  const cases: [string, string, string][] = [
    ['quarantined', 'conflict', 'is held back right now, so you cannot read it'],
    ['held', 'conflict', 'is held back right now, so you cannot read it'],
    ['input_pending', 'conflict', 'an input request is pending on %terminal:dev'],
    ['target_gone', 'not_found', 'There is no %terminal:dev in this session any more.'],
    ['hold_unavailable', 'unavailable', '%terminal:dev cannot be acted on right now (hold_unavailable).'],
  ];
  for (const [refused, code, sentence] of cases)
    it(`says ${refused} in this domain’s words`, async () => {
      const w = world({ rows: [mine], refuse: refused as never });
      const error = await refusalOf(w.service.call(agent, { tool: 'terminal.read', name: 'dev' }));
      expect(error.code).toBe(code);
      expect(error.message).toContain(sentence);
    });

  it('tells a person about a held read in their own words, with no control to end it', async () => {
    const w = world({ rows: [mine], refuse: 'quarantined' });
    const error = await refusalOf(w.service.call(person, { tool: 'terminal.read', name: 'dev' }));
    expect(error.message).toBe('%terminal:dev is held back right now. Try again shortly.');
  });
});

describe('waiting on a terminal', () => {
  it('ends when the shell is back in the foreground, and says the command ended', async () => {
    const w = world({ rows: [mine], screens: ['$ done'] });
    const waited = await w.service.call(agent, { tool: 'terminal.wait', name: 'dev', exit: true, timeoutMs: 5_000 });
    expect(waited).toEqual({ summary: 'The command ended in %terminal:dev.', matched: true, output: '$ done' });
  });

  it('keeps waiting while a program runs, and times out saying so with what is on screen', async () => {
    const w = world({ rows: [mine], foreground: async () => 'vim', screens: ['editing'] });
    const waited = await w.service.call(person, { tool: 'terminal.wait', name: 'dev', exit: true, timeoutMs: 600 });
    expect(waited.matched).toBe(false);
    expect(waited.summary).toBe('Still waiting on %terminal:dev: the wait timed out.');
    expect(waited.output).toBe('editing');
  });

  it('reads the text it waits for masked, so a typed secret cannot be matched', async () => {
    const w = world({ rows: [mine], screens: ['login: hunter2', 'login: hunter2', 'login: hunter2'] });
    const hidden = await w.service.call(person, {
      tool: 'terminal.wait',
      name: 'dev',
      text: 'hunter2',
      timeoutMs: 300,
    });
    expect(hidden.matched).toBe(false);
    expect(hidden.output).toBe('login: ***');
    const seen = await w.service.call(person, { tool: 'terminal.wait', name: 'dev', text: 'login', timeoutMs: 300 });
    expect(seen).toMatchObject({ summary: 'The text appeared in %terminal:dev.', matched: true });
  });

  it('reports a terminal that closed under the wait as matched', async () => {
    const gone = world({
      rows: [mine],
      foreground: async () => {
        throw new TerminalMountError('not_found', 'no such terminal');
      },
    });
    expect(await gone.service.call(agent, { tool: 'terminal.wait', name: 'dev', exit: true })).toEqual({
      summary: '%terminal:dev closed while waiting.',
      matched: true,
    });
    const broken = world({
      rows: [mine],
      foreground: async () => {
        throw new TerminalMountError('capacity', 'tmux is busy');
      },
    });
    const refused = await refusalOf(broken.service.call(agent, { tool: 'terminal.wait', name: 'dev', exit: true }));
    expect([refused.code, refused.message]).toEqual(['capacity', 'tmux is busy']);
  });

  it('stops an agent’s wait the moment a person takes the terminal over', async () => {
    const w = world({ rows: [mine] });
    await w.service.control(SESSION, { action: 'takeover', key: 'dev' }, { by: 'local' });
    const refused = await refusalOf(w.service.call(agent, { tool: 'terminal.wait', name: 'dev', exit: true }));
    expect(refused.code).toBe('taken_over');
  });
});

describe('an error that is nobody’s refusal', () => {
  it('passes a genuine defect through untouched', async () => {
    const w = world({
      rows: [mine],
      foreground: async () => {
        throw new TypeError('a genuine defect');
      },
    });
    const call: TerminalToolCall = { tool: 'terminal.wait', name: 'dev', exit: true };
    const error = await refusalOf(w.service.call(agent, call));
    expect(error).toBeInstanceOf(TypeError);
  });
});

describe('the control view', () => {
  it('keeps only the tabs and asks of terminals that are still alive, and reads the journal once', async () => {
    const w = world({ rows: [mine] });
    await w.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev', message: 'look' });
    expect((await w.service.controlView(SESSION)).asked).toHaveLength(1);
    w.rows.length = 0;
    const view = await w.service.controlView(SESSION);
    expect([view.opened, view.asked]).toEqual([[], []]);
    expect(w.historyReads()).toBe(1);
  });
});

describe('what a person has done to a terminal, remembered across a restart', () => {
  const event = (type: string, data: unknown): RecordedSurfaceEvent => ({ type, data });
  const surface = { surface: 'terminal', id: 't-1', name: 'dev' };

  it('replays takeovers, hand backs, opens, asks and hand overs from the journal, and ignores what does not parse', async () => {
    const w = world({
      rows: [mine],
      history: [
        event('surface.takeover', { ...surface, by: { by: 'local' }, since: AT }),
        event('surface.takeover', { nonsense: true }),
        event('surface.opened', { ...surface, agentSessionId: SESSION, at: AT }),
        event('surface.opened', { nonsense: true }),
        event('surface.asked', { ...surface, agentSessionId: SESSION, at: AT }),
        event('surface.asked', { nonsense: true }),
        event('surface.handed', { ...surface, by: { by: 'local' }, at: AT }),
        event('surface.handed', { nonsense: true }),
        event('surface.driving', {}),
        event('surface.handback', { nonsense: true }),
      ],
    });
    const view = await w.control.view(SESSION, 'terminal');
    expect(view.takeovers).toHaveLength(1);
    expect(view.opened).toHaveLength(1);
    // The standing takeover clears the ask that came after it only if it came before; this ask came after.
    expect(view.asked).toHaveLength(1);
    expect(view.handed).toHaveLength(1);
    expect(await w.control.isHanded(SESSION, { surface: 'terminal', id: 't-1' })).toBe(true);
    expect(await w.control.isHanded(SESSION, { surface: 'terminal', id: 't-9' })).toBe(false);
  });

  it('lets a later hand back release a takeover and clear the ask', async () => {
    const w = world({
      history: [
        event('surface.asked', { ...surface, agentSessionId: SESSION, at: AT }),
        event('surface.takeover', { ...surface, by: { by: 'human', deviceId: 'phone' }, since: AT }),
        event('surface.handback', { ...surface, at: AT }),
      ],
    });
    const view = await w.control.view(SESSION, 'terminal');
    expect([view.takeovers, view.asked]).toEqual([[], []]);
  });

  it('asks the journal again after it could not be read, rather than remembering it as empty', async () => {
    let reads = 0;
    const control = new SurfaceControl(
      {
        publish: async () => undefined,
        history: async () => {
          reads += 1;
          if (reads === 1) throw new Error('journal unreadable');
          return [];
        },
      },
      { now: () => 1 },
    );
    await expect(control.view(SESSION, 'terminal')).rejects.toThrow('journal unreadable');
    expect((await control.view(SESSION, 'terminal')).takeovers).toEqual([]);
    expect(reads).toBe(2);
  });

  it('takes a surface over once, and a second takeover returns the one that stands', async () => {
    const w = world();
    const target = { surface: 'terminal' as const, id: 't-1', name: 'dev' };
    const first = await w.control.takeover(SESSION, target, { by: 'local' });
    const second = await w.control.takeover(SESSION, target, { by: 'human', deviceId: 'phone' });
    expect(second).toEqual(first);
    expect(w.published.filter(e => e.type === 'surface.takeover')).toHaveLength(1);
    await w.control.handback(SESSION, target);
    await w.control.handback(SESSION, target);
    expect(w.published.filter(e => e.type === 'surface.handback')).toHaveLength(1);
    await w.control.hand(SESSION, target, { by: 'local' });
    await w.control.hand(SESSION, target, { by: 'local' });
    expect(w.published.filter(e => e.type === 'surface.handed')).toHaveLength(1);
  });

  it('keeps its driving marker for half its window before it publishes a fresh one', async () => {
    const w = world();
    const target = { surface: 'terminal' as const, id: 't-1' };
    await w.control.drove(SESSION, target, {});
    await w.control.drove(SESSION, target, {});
    expect(w.published).toHaveLength(1);
    w.advance(10_000);
    await w.control.drove(SESSION, target, {});
    expect(w.published).toHaveLength(2);
    w.advance(60_000);
    expect((await w.control.view(SESSION, 'terminal')).driving).toEqual([]);
  });
});

describe('a ferret that works by itself does not hand a terminal to the owner', () => {
  const byItself: OwnerReachView = {
    allowed: false,
    sentence:
      'You work by yourself, so you do not ask the owner. Tell your lead, with the whole question: fy send lead-1 "…"',
    lead: 'lead-1',
    interactiveAbove: true,
  };
  const raised: string[] = [];
  const watched = (reach: OwnerReachView) => {
    raised.length = 0;
    return world({
      rows: [mine],
      reach,
      raiseInput: async () => {
        raised.push('input');
        return ok('r-1' as never);
      },
    });
  };

  it("refuses terminal_ask_owner with the rule's sentence, the lead's command and the exact words, and raises nothing", async () => {
    const w = watched(byItself);
    const refused = await refusalOf(
      w.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev', message: 'sign in' }),
    );
    expect(refused.code).toBe('forbidden');
    expect(refused.message).toContain('fy send lead-1');
    expect(refused.message).toContain('%terminal:dev');
    expect(refused.message).toContain('sign in');
    expect(w.published).toEqual([]);
    expect(raised).toEqual([]);
    expect(w.asked).toEqual([SESSION]);
  });

  it('refuses it with no lead above too, and says nobody above can pass it on', async () => {
    const alone: OwnerReachView = {
      allowed: false,
      sentence: 'You work by yourself, so you do not ask the owner, and no ferret above you can pass it on.',
      interactiveAbove: false,
    };
    const w = watched(alone);
    const refused = await refusalOf(w.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev' }));
    expect(refused.code).toBe('forbidden');
    expect(refused.message).toContain('no ferret above you can pass it on');
    expect(w.published).toEqual([]);
  });

  it("passes a ferret's ask on as Ferretry's own item when no live ferret is above it, and says so instead of naming a lead", async () => {
    const alone: OwnerReachView = {
      allowed: false,
      sentence: 'You work by yourself, so you do not ask the owner, and no ferret above you can pass it on.',
      interactiveAbove: false,
    };
    const w = world({ rows: [mine], reach: alone });
    const refused = await refusalOf(
      w.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev', message: 'sign in' }),
    );
    expect(refused.message).toBe(PASSED_ON);
    expect(refused.message).not.toContain('What your lead needs to hear');
    expect(w.passedOn).toHaveLength(1);
    expect(w.passedOn[0]?.ferret).toBe(SESSION);
    expect(w.passedOn[0]?.question).toContain('%terminal:dev');
    expect(w.passedOn[0]?.question).toContain('sign in');
    expect(w.published).toEqual([]);
  });

  it("passes nothing on with a live lead above, for an unreadable rule, or for the owner's own ferret; and a pass that fails says the sentence only", async () => {
    const withLead = world({ rows: [mine], reach: byItself });
    await refusalOf(withLead.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev' }));
    expect(withLead.passedOn).toEqual([]);
    const unreadable = world({ rows: [mine], reach: 'unreadable' });
    await refusalOf(unreadable.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev' }));
    expect(unreadable.passedOn).toEqual([]);
    const alone: OwnerReachView = {
      allowed: false,
      sentence: 'No ferret above you can pass it on.',
      interactiveAbove: false,
    };
    const failing = world({ rows: [mine], reach: alone, pass: 'fails' });
    const refused = await refusalOf(failing.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev' }));
    expect(refused.message).toBe('No ferret above you can pass it on.');
    const own = world({ rows: [mine], reach: { allowed: true } });
    await own.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev' });
    expect(own.passedOn).toEqual([]);
  });

  it('refuses askOwner on terminal_open before the terminal is even opened', async () => {
    const w = world({ reach: byItself });
    const refused = await refusalOf(w.service.call(agent, { tool: 'terminal.open', name: 'dev', askOwner: 'sign in' }));
    expect(refused.code).toBe('forbidden');
    expect(refused.message).toContain('fy send lead-1');
    expect(w.rows).toEqual([]);
    expect(w.published).toEqual([]);
  });

  it('lets the same open through when it asks nothing of the owner', async () => {
    const w = world({ reach: byItself });
    const opened = await w.service.call(agent, { tool: 'terminal.open', name: 'dev' });
    expect(opened.summary).toContain('Opened %terminal:dev');
    expect(w.asked).toEqual([]);
  });

  it('refuses when the rule cannot be read, and when the machine offers no rule at all', async () => {
    for (const reach of ['unreadable', 'throws', 'no-port'] as const) {
      const w = world({ rows: [mine], reach });
      const refused = await refusalOf(w.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev' }));
      expect(refused.code).toBe('forbidden');
      expect(refused.message).toContain('cannot be read');
      expect(w.published).toEqual([]);
    }
  });

  it("lets the owner's own interactive ferret hand the terminal over, as today", async () => {
    const w = world({ rows: [mine], reach: { allowed: true } });
    const done = await w.service.call(agent, { tool: 'terminal.ask_owner', name: 'dev', message: 'look' });
    expect(done.summary).toContain('Asked the owner to take over %terminal:dev');
    expect(w.published.map(event => event.type)).toContain('surface.asked');
  });

  it("does not ask the rule for a value or a phone approval: those are the owner's item through the Vault", async () => {
    const w = watched(byItself);
    await w.service.call(agent, { tool: 'terminal.request_input', name: 'dev', raise: {} as never });
    expect(raised).toEqual(['input']);
    expect(w.asked).toEqual([]);
  });
});

describe("a lead asks for its helper's terminal", () => {
  const helperTerminal: Row = {
    id: 't-9',
    name: 'dev',
    title: 'dev',
    openedBy: { by: 'agent', sessionId: 'helper-1' },
  };
  const leads = async (_lead: string, reference: string) =>
    reference === 'Willow'
      ? ({ ok: true, helper: 'helper-1' } as const)
      : ({ ok: false, sentence: 'not yours' } as const);
  const ask = (helper: string) =>
    ({ tool: 'terminal.request_input', name: 'dev', raise: {} as never, helper }) as TerminalToolCall;

  it("looks the terminal up in the HELPER's session, raises the value request for the helper naming the lead, and never says a value", async () => {
    const w = world({ helperOf: leads, rowsBySession: { 'helper-1': [helperTerminal], [SESSION]: [] } });
    const answer = await w.service.call(agent, ask('Willow'));
    expect(w.listed).toEqual(['helper-1']);
    expect(w.raisedFor).toEqual([{ ferret: 'helper-1', askedBy: SESSION }]);
    expect(answer.summary).toContain('of your helper');
    expect(answer.summary).toContain('neither you nor the helper reads it');
  });

  it("never opens the helper's terminal to the lead: the lead's own session does not have it", async () => {
    const w = world({ helperOf: leads, rowsBySession: { 'helper-1': [], [SESSION]: [helperTerminal] } });
    const refused = await refusalOf(w.service.call(agent, ask('Willow')));
    expect(refused.code).toBe('not_found');
    expect(w.raisedFor).toEqual([]);
  });

  it("refuses a terminal the helper did not open or was not handed (the same check as for one's own)", async () => {
    const theirsToo: Row = { id: 't-8', name: 'dev', title: 'dev', openedBy: { by: 'local' } };
    const w = world({ helperOf: leads, rowsBySession: { 'helper-1': [theirsToo] } });
    const refused = await refusalOf(w.service.call(agent, ask('Willow')));
    expect(refused.code).toBe('forbidden');
    expect(w.raisedFor).toEqual([]);
  });

  it("refuses a stranger, the lead's own lead and a gone helper with the one sentence, and looks nothing up", async () => {
    const w = world({ helperOf: leads, rowsBySession: { 'helper-1': [helperTerminal] } });
    const refused = await refusalOf(w.service.call(agent, ask('someone-else')));
    expect([refused.code, refused.message]).toEqual(['forbidden', 'not yours']);
    expect(w.listed).toEqual([]);
    expect(w.raisedFor).toEqual([]);
  });

  it('refuses when the machine offers no helper rule, and for a person', async () => {
    const none = world({ rowsBySession: { 'helper-1': [helperTerminal] } });
    expect((await refusalOf(none.service.call(agent, ask('Willow')))).code).toBe('unavailable');
    const w = world({ helperOf: leads, rowsBySession: { 'helper-1': [helperTerminal] } });
    const refused = await refusalOf(w.service.call(person, ask('Willow')));
    expect(refused.code).toBe('bad_request');
    expect(w.raisedFor).toEqual([]);
  });

  it('a request with no helper is bound to the caller exactly as before', async () => {
    const w = world({ helperOf: leads, rows: [mine] });
    await w.service.call(agent, { tool: 'terminal.request_input', name: 'dev', raise: {} as never });
    expect(w.raisedFor).toEqual([{ ferret: SESSION, askedBy: undefined }]);
    expect(w.listed).toEqual([SESSION]);
  });

  it("does not let a lead hand a helper's terminal to the owner or send keys to it: no other power over it", async () => {
    const w = world({ helperOf: leads, rowsBySession: { 'helper-1': [helperTerminal], [SESSION]: [] } });
    const refused = await refusalOf(
      w.service.call(agent, { tool: 'terminal.send', name: 'dev', text: 'x', helper: 'Willow' } as never),
    );
    expect(refused.code).toBe('not_found');
  });
});

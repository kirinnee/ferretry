import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { renderFerret, renderSessionTable } from '../../../../cli/lib/session/display.ts';
import { SessionCommandError } from '../../../../cli/lib/session/errors.ts';
import { ResumeSessionController } from '../../../../cli/lib/session/lifecycle-controllers.ts';
import { SuggestNamesController } from '../../../../cli/lib/session/name-controller.ts';
import { PinAgentController } from '../../../../cli/lib/session/pin-agent.ts';
import { ListSessionsController } from '../../../../cli/lib/session/ps-controller.ts';
import { RenameSessionController } from '../../../../cli/lib/session/rename-controller.ts';
import { RevokeCredentialController } from '../../../../cli/lib/session/revoke-credential.ts';
import { selectSessions } from '../../../../cli/lib/session/selection.ts';
import { SignalSessionController } from '../../../../cli/lib/session/signal-controller.ts';
import { StartSessionController } from '../../../../cli/lib/session/start-controller.ts';
import { buildStartRequest } from '../../../../cli/lib/session/start-request.ts';
import { SessionStatusController } from '../../../../cli/lib/session/status-controller.ts';
import { SessionSubtreeController } from '../../../../cli/lib/session/subtree-controller.ts';
import { renderSubtreeTable } from '../../../../cli/lib/session/subtree-table.ts';
import { capturedPresenter, RecordingApi } from './controller-doubles.ts';
import { sessionView } from './session-fixtures.ts';

const PLAIN = { amber: (cell: string) => cell };
const AMBER = { amber: (cell: string) => `<${cell}>` };

const fleet = [
  sessionView({ id: 'lead', name: 'wren' }),
  sessionView({ id: 'mid', name: 'fern', parent: 'lead' }),
  sessionView({ id: 'kid', name: 'ash', parent: 'mid', runtime: undefined }),
  sessionView({
    id: 'old',
    name: 'oak',
    parent: 'lead',
    state: 'stopped',
    stateAt: '2026-11-06T08:00:00.000Z' as never,
  }),
  sessionView({ id: 'solo', name: 'elm', pack: 'batch' as never }),
];

const caught = async (work: Promise<unknown>): Promise<unknown> =>
  await work.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('fy ps', () => {
  test('V-0366 lists the running ferrets in a measured table; -a adds the stopped ones', async () => {
    const { io, presenter } = capturedPresenter();
    await new ListSessionsController(new RecordingApi({ list: fleet }), presenter, PLAIN).execute();
    expect(io.out[0]).toMatch(
      /^TEAMMATE\s+ID\s+STATE\s+HARNESS\s+RUNTIME\s+MODEL\s+MODE\s+ROLE\s+PACK\s+PARENT\s+TASK\s+LABEL$/u,
    );
    expect(io.out.join('\n')).not.toContain('oak');
    expect(io.reported).toEqual(io.out);

    const all = capturedPresenter();
    await new ListSessionsController(new RecordingApi({ list: fleet }), all.presenter, PLAIN).execute({ all: true });
    expect(all.io.out.join('\n')).toContain('oak');
  });

  test('V-0366 --json reports the selected set, and an empty selection says which filter emptied it', async () => {
    const { io, presenter } = capturedPresenter();
    await new ListSessionsController(new RecordingApi({ list: fleet }), presenter, PLAIN).execute({
      pack: 'batch',
      json: true,
    });
    expect((JSON.parse(io.out[0] ?? '[]') as { id: string }[]).map(row => row.id)).toEqual(['solo']);
    expect(selectSessions(fleet, { pack: 'none' }).emptyMessage).toBe('no ferrets in pack "none"');
    expect(selectSessions([fleet[3]!]).emptyMessage).toBe('no running ferrets; 1 is stopped (use -a to show it)');
    expect(selectSessions([]).emptyMessage).toBe('no ferrets');
  });

  test('a running ferret with no runtime is the amber cell, and a PIN column shows only while one is pinned', () => {
    const plain = renderSessionTable(fleet.slice(0, 3), AMBER);
    expect(plain[0]?.startsWith('TEAMMATE')).toBe(true);
    expect(plain[3]).toContain('<-');
    const pinned = renderSessionTable(
      [{ ...fleet[0]!, pinnedAt: '2026-11-01T10:00:00.000Z' as Instant }, fleet[1]!],
      PLAIN,
    );
    expect(pinned[0]?.startsWith('PIN')).toBe(true);
    expect(pinned[1]?.startsWith('*')).toBe(true);
  });
});

describe('fy status', () => {
  test('V-0445 shows one ferret in detail, or as JSON', async () => {
    const api = new RecordingApi({ get: fleet[1] });
    const { io, presenter } = capturedPresenter();
    await new SessionStatusController(api, presenter).execute('fern');
    expect(io.out).toEqual(renderFerret(fleet[1]!));
    expect(io.out[0]).toContain('fern (mid)');
    expect(io.out[0]).toContain('parent=lead');
    expect(api.calls).toEqual([{ method: 'get', args: ['fern'] }]);
  });

  test('fy status reads the last words of a ferret that ended on its own through the stored last screen, and nothing else does', async () => {
    const SCREEN = '$ build\n\nout of memory\nKilled\n';
    const asked: string[] = [];
    const lastScreen = async (id: string) => {
      asked.push(id);
      return SCREEN;
    };
    const ended = sessionView({ id: 'mid', name: 'fern', state: 'stopped', cause: { kind: 'signal', signal: 9 } });
    type Reader = (id: string) => Promise<string | undefined>;
    const run = async (view: typeof ended, json = false, read: Reader | null = lastScreen) => {
      const { io, presenter } = capturedPresenter();
      const api = { get: async () => view, ...(read === null ? {} : { lastScreen: read }) } as never;
      await new SessionStatusController(api, presenter).execute('fern', { json });
      return io.out.join('\n');
    };
    expect(await run(ended)).toContain('    out of memory\n    Killed');
    expect(asked).toEqual(['mid']);
    // `--json` is the record exactly as the daemon answered it: no screen, and no read of one.
    asked.length = 0;
    const json = await run(ended, true);
    expect(json).not.toContain('Killed');
    expect(asked).toEqual([]);
    // A stop, a live ferret and a missing reader read nothing; a reader that finds none says only why it ended.
    for (const view of [
      sessionView({ id: 'mid', state: 'stopped', cause: { kind: 'stopped' } }),
      sessionView({ id: 'mid', state: 'working' }),
    ])
      expect(await run(view)).not.toContain('Killed');
    expect(asked).toEqual([]);
    expect(await run(ended, false, null)).toContain('ended: the agent was killed by signal 9');
    expect(await run(ended, false, null)).not.toContain('its last words');
    expect(await run(ended, false, async () => undefined)).not.toContain('its last words');
  });

  test('V-0445 --subtree draws the helpers from parent links, indented, an ended one marked', async () => {
    const api = {
      subtree: async (reference: string) => {
        expect(reference).toBe('wren');
        return {
          root: { id: fleet[0]!.id, name: 'wren' },
          at: '2026-11-06T09:00:00.000Z' as Instant,
          endedWindowMs: 7200000,
          rows: [
            {
              id: fleet[1]!.id,
              name: 'fern',
              depth: 1,
              state: 'running' as const,
              ferretState: 'working' as const,
              last: { at: '2026-11-06T08:59:00.000Z', kind: 'note' as const, text: '[excerpt withheld]' },
            },
            { id: fleet[2]!.id, name: 'ash', depth: 2, state: 'waiting' as const, ferretState: 'idle' as const },
            {
              id: fleet[3]!.id,
              name: 'oak',
              depth: 1,
              state: 'ended' as const,
              ferretState: 'stopped' as const,
              endedAt: '2026-11-06T08:00:00.000Z',
            },
          ],
        };
      },
    };
    const { io, presenter } = capturedPresenter();
    await new SessionSubtreeController(
      api,
      presenter,
      {},
      { nowMs: () => Date.parse('2026-11-06T09:00:00.000Z') },
    ).execute('wren');
    expect(io.out[0]).toBe('wren (lead): 3 descendants');
    expect(io.out.join(' ')).toContain('[excerpt withheld]');
    expect(io.out.slice(2).map(line => line.trimEnd())).toEqual([
      expect.stringMatching(/^fern\s/u),
      expect.stringMatching(/^ {2}ash\s/u),
      expect.stringMatching(/^oak\s.*ended 1h/u),
    ]);
  });

  test('--subtree keeps an ended helper only inside the window, and refuses with no ferret named', async () => {
    expect(
      renderSubtreeTable(
        {
          root: { id: fleet[0]!.id, name: 'wren' },
          at: '2026-11-06T09:00:00.000Z' as Instant,
          rows: [],
          endedWindowMs: 7200000,
        },
        undefined,
      ),
    ).toEqual(['wren (lead): 0 descendants; ended ones show for 120m']);
    const { presenter } = capturedPresenter();
    expect(
      await caught(
        new SessionSubtreeController(
          {
            subtree: async () => {
              throw new Error('must not read');
            },
          },
          presenter,
          {},
        ).execute(undefined),
      ),
    ).toBeInstanceOf(SessionCommandError);
  });
});

describe('fy name', () => {
  test('V-0333 fy name prints the suggested callsigns, as lines or JSON, and refuses a count that is not whole', async () => {
    const api = new RecordingApi({ suggestNames: ['ash', 'elm'] });
    const { io, presenter } = capturedPresenter();
    await new SuggestNamesController(api, presenter).execute({ count: 2 });
    await new SuggestNamesController(api, presenter).execute({ json: true });
    expect(io.out).toEqual(['ash', 'elm', JSON.stringify(['ash', 'elm'], null, 2)]);
    expect(api.calls).toEqual([
      { method: 'suggestNames', args: [2] },
      { method: 'suggestNames', args: [1] },
    ]);
    expect(
      await caught(new SuggestNamesController(api, presenter).execute({ count: Number('banana') })),
    ).toBeInstanceOf(SessionCommandError);
  });
});

describe('fy rename', () => {
  test('V-0371 checks the name against the ferret name grammar, then lets the daemon claim it', async () => {
    const api = new RecordingApi();
    const { io, presenter } = capturedPresenter();
    await new RenameSessionController(api, presenter).execute(' wren ', 'mary-jane');
    expect(api.calls).toEqual([{ method: 'rename', args: ['wren', { name: 'mary-jane' }] }]);
    expect(io.out).toEqual(['renamed wren: Mary-Jane']);
  });

  test('V-0371 --title sends a new task title, alongside or instead of a name, and shows it', async () => {
    const api = new RecordingApi();
    const { io, presenter } = capturedPresenter();
    const subject = new RenameSessionController(api, presenter);
    await subject.execute('wren', undefined, { title: ' Fix the login ' });
    await subject.execute('wren', 'ash', { title: 'New title' });
    expect(api.calls).toEqual([
      { method: 'rename', args: ['wren', { title: 'Fix the login' }] },
      { method: 'rename', args: ['wren', { name: 'ash', title: 'New title' }] },
    ]);
    expect(io.out).toEqual(['renamed wren: Wren — Fix the login', 'renamed wren: Ash — New title']);
  });

  test('V-0371 refuses no name and no title, and a bad name, before anything is sent', async () => {
    const api = new RecordingApi();
    const { presenter } = capturedPresenter();
    const subject = new RenameSessionController(api, presenter);
    for (const attempt of [
      subject.execute('wren', undefined),
      subject.execute('wren', '  ', { title: '  ' }),
      subject.execute('wren', 'no/slash'),
    ])
      expect(await caught(attempt)).toBeInstanceOf(SessionCommandError);
    expect(api.calls).toEqual([]);
  });
});

describe('fy resume', () => {
  test('V-0376 revives the ferret and shows it, sending a message to deliver on revival', async () => {
    const api = new RecordingApi({ get: sessionView({ id: 'lead', name: 'wren', state: 'stopped' }) });
    const { io, presenter } = capturedPresenter();
    await new ResumeSessionController(api, presenter, 'fy').execute('wren');
    await new ResumeSessionController(api, presenter, 'fy').execute('wren', { message: ' go on ' });
    expect(api.calls.filter(call => call.method === 'resume')).toEqual([
      { method: 'resume', args: ['wren', undefined] },
      { method: 'resume', args: ['wren', 'go on'] },
    ]);
    expect(io.out[0]).toContain('wren (lead)');
  });

  test('says that a living ferret did not get the words, names fy send, and resumes nothing; without words it is as before', async () => {
    for (const state of ['idle', 'working', 'starting'] as const) {
      const api = new RecordingApi({ get: sessionView({ id: 'lead', name: 'wren', state }) });
      const { presenter } = capturedPresenter();
      const subject = new ResumeSessionController(api, presenter, 'fy');
      await expect(subject.execute('wren', { message: 'green' })).rejects.toThrow(
        'wren is still alive, so there is nothing to resume and your words were NOT passed on. Use: fy send wren "<message>"',
      );
      expect(api.calls.filter(call => call.method === 'resume')).toEqual([]);
      await subject.execute('wren', { message: '  ' });
      expect(api.calls.filter(call => call.method === 'resume')).toEqual([
        { method: 'resume', args: ['wren', undefined] },
      ]);
    }
  });
});

describe('fy signal', () => {
  test('V-0437 records a signal for the named ferret, and a declared wait says what it waits for', async () => {
    const api = new RecordingApi({
      signal: { waiting: { peer: 'p1', peerName: 'fern', until: '2026-11-06T10:00:00.000Z' } },
    });
    const { io, presenter } = capturedPresenter();
    const subject = new SignalSessionController(api, presenter, {});
    await subject.execute('waiting', undefined, { session: 'wren', peer: 'fern', until: '1h' });
    expect(api.calls[0]).toEqual({
      method: 'signal',
      args: ['wren', 'waiting', undefined, { until: '1h', peer: 'fern' }],
    });
    expect(io.out[0]).toStartWith('waiting recorded for a reply from fern until 2026-11-06T10:00:00.000Z');
  });

  test('V-0437 refuses an unknown kind, no ferret, help without a message and wait flags on another kind', async () => {
    const api = new RecordingApi();
    const { presenter } = capturedPresenter();
    const subject = new SignalSessionController(api, presenter, {});
    for (const attempt of [
      subject.execute('finished', undefined, { session: 'wren' }),
      subject.execute('done', undefined, {}),
      subject.execute('help', undefined, { session: 'wren' }),
      subject.execute('done', undefined, { session: 'wren', until: '1h' }),
    ])
      expect(await caught(attempt)).toBeInstanceOf(SessionCommandError);
    expect(api.calls).toEqual([]);
  });

  test('working --for sends the duration and reason, and says the Warden will not nudge before the declared time', async () => {
    const api = new RecordingApi({
      signal: { working: { until: '2026-11-06T11:00:00.000Z', why: 'full test suite' } },
    });
    const { io, presenter } = capturedPresenter();
    await new SignalSessionController(api, presenter, {}).execute('working', undefined, {
      session: 'wren',
      for: ' 2h ',
      why: ' full test suite ',
    });
    expect(api.calls[0]).toEqual({
      method: 'signal',
      args: ['wren', 'working', undefined, { for: '2h', why: 'full test suite' }],
    });
    expect(io.out).toEqual([
      'working recorded until 2026-11-06T11:00:00.000Z — you are not parked; the Warden will not nudge you before then',
    ]);
  });

  test('a done of a ferret that goes on until its turn is over says so; one that stopped it is only confirmed', async () => {
    const said = async (state?: string) => {
      const { io, presenter } = capturedPresenter();
      const api = new RecordingApi({ signal: state === undefined ? {} : { state } });
      await new SignalSessionController(api, presenter, {}).execute('done', undefined, { session: 'wren' });
      return io.out;
    };
    const [words] = await said('working');
    expect(words).toStartWith('done taken: you are stopped when this turn is over');
    expect(words).toContain('say done again');
    expect(words).toEndWith('A turn that goes on is ended after ten minutes.');
    expect(await said('stopped')).toEqual(['done signal recorded']);
    expect(await said()).toEqual(['done signal recorded']);
  });

  test('a plain working signal sends no --for/--why and keeps the short confirmation', async () => {
    const api = new RecordingApi({ signal: {} });
    const { io, presenter } = capturedPresenter();
    await new SignalSessionController(api, presenter, {}).execute('working', undefined, { session: 'wren' });
    expect(api.calls[0]).toEqual({ method: 'signal', args: ['wren', 'working', undefined, {}] });
    expect(io.out).toEqual(['working signal recorded']);
  });

  test('a blank --for/--why is treated as absent, so a bare working still needs no declared work back', async () => {
    const api = new RecordingApi({ signal: {} });
    const { io, presenter } = capturedPresenter();
    await new SignalSessionController(api, presenter, {}).execute('working', undefined, {
      session: 'wren',
      for: '  ',
    });
    expect(api.calls[0]?.args[3]).toEqual({});
    expect(io.out).toEqual(['working signal recorded']);
  });

  test('--for/--why are refused on any kind but working, and --why alone is refused, before the daemon is asked', async () => {
    const api = new RecordingApi();
    const { presenter } = capturedPresenter();
    const subject = new SignalSessionController(api, presenter, {});
    const offKind = await caught(subject.execute('done', undefined, { session: 'wren', for: '1h' }));
    expect(offKind).toBeInstanceOf(SessionCommandError);
    expect((offKind as Error).message).toBe('--for/--why apply to `signal working`');
    const offWhy = await caught(subject.execute('waiting', undefined, { session: 'wren', why: 'tests' }));
    expect((offWhy as Error).message).toBe('--for/--why apply to `signal working`');
    const whyAlone = await caught(subject.execute('working', undefined, { session: 'wren', why: 'tests' }));
    expect(whyAlone).toBeInstanceOf(SessionCommandError);
    expect((whyAlone as Error).message).toBe('--why goes with --for: say how long the work will take');
    expect(api.calls).toEqual([]);
  });

  test('working --for fails loudly when the daemon accepts it but declares no long work', async () => {
    const api = new RecordingApi({ signal: {} });
    const { io, presenter } = capturedPresenter();
    await expect(
      new SignalSessionController(api, presenter, {}).execute('working', undefined, { session: 'wren', for: '1h' }),
    ).rejects.toThrow('daemon accepted working --for but returned no declared long work');
    expect(io.out).toEqual([]);
  });

  test('working --for --json answers the daemon answer as JSON', async () => {
    const answer = { working: { until: '2026-11-06T11:00:00.000Z' } };
    const api = new RecordingApi({ signal: answer });
    const { io, presenter } = capturedPresenter();
    await new SignalSessionController(api, presenter, {}).execute('working', undefined, {
      session: 'wren',
      for: '1h',
      json: true,
    });
    expect(JSON.parse(io.out[0] ?? 'null')).toEqual(answer);
  });
});

describe('fy start', () => {
  test('V-0443 sends the folder, runtime, name and prompt Ferrets start takes, then shows the ferret', async () => {
    const api = new RecordingApi({ get: { ...fleet[0]!, state: 'starting' } });
    const { io, presenter } = capturedPresenter();
    await new StartSessionController(api, presenter, { cwd: '/work/repo' }, 'fy').execute({
      mode: 'auto',
      agent: 'claude-alpha',
      teammate: 'wren',
      cwd: 'sub',
      prompt: ' fix the bug ',
    });
    expect(api.calls[0]).toEqual({
      method: 'start',
      args: [{ folder: '/work/repo/sub', runtime: 'claude-alpha', name: 'wren', prompt: 'fix the bug', mode: 'auto' }],
    });
    expect(io.err).toEqual(['note: lead is still starting — watch it with `fy ps` or `fy status lead`']);
  });

  test('a start that is waiting for the machine says where it stands, that it starts by itself and that its lead is told, how to wait for it and how to cancel it', async () => {
    const waiting = {
      since: '2026-12-22T10:00:00.000Z',
      condition: 'waits for memory, 2 ahead of it, starts by itself',
    } as never;
    const api = new RecordingApi({ get: { ...fleet[1]!, state: 'starting', waiting } });
    const { io, presenter } = capturedPresenter();
    await new StartSessionController(api, presenter, { cwd: '/w' }, 'fy').execute({ mode: 'auto', prompt: 'go' });
    expect(io.err).toEqual([
      `${fleet[1]!.name} waits for memory, 2 ahead of it. It starts by itself, and you are told when it does.\n  fy wait mid   returns its result once it has run\n  fy stop mid   cancels it; nothing has started`,
    ]);
    // never the "still starting" note: it is not slow, it is in line
    expect(io.err.join('')).not.toContain('still starting');
    // the words speak about the ferret, never to the reader
    expect(io.err.join('')).not.toMatch(/ahead of you|you are next/u);
  });

  test('a start in line that has NO lead does not promise to tell anybody: the sentence ends after "starts by itself"', async () => {
    const waiting = {
      since: '2026-12-22T10:00:00.000Z',
      condition: 'waits for memory, it is next, starts by itself',
    } as never;
    const api = new RecordingApi({ get: { ...fleet[0]!, state: 'starting', waiting } });
    const { io, presenter } = capturedPresenter();
    await new StartSessionController(api, presenter, { cwd: '/w' }, 'fy').execute({ mode: 'auto', prompt: 'go' });
    expect(io.err[0]?.split('\n')[0]).toBe(`${fleet[0]!.name} waits for memory, it is next. It starts by itself.`);
    expect(io.err.join('')).not.toContain('you are told');
  });

  test("a form that is not the line's own short form is said as it is", async () => {
    const waiting = { since: '2026-12-22T10:00:00.000Z', condition: 'something else' } as never;
    const api = new RecordingApi({ get: { ...fleet[1]!, state: 'starting', waiting } });
    const { io, presenter } = capturedPresenter();
    await new StartSessionController(api, presenter, { cwd: '/w' }, 'fy').execute({ mode: 'auto', prompt: 'go' });
    expect(io.err[0]?.split('\n')[0]).toBe(`${fleet[1]!.name}: something else.`);
  });

  test('E-266 prints the daemon’s "Started without Fast" sentence on its own line after the ferret, and stays quiet without one', async () => {
    const notice = 'Started without Fast: Codex’s model list is still loading; try again in a few seconds';
    const noisy = capturedPresenter();
    await new StartSessionController(
      new RecordingApi({ get: fleet[0], startNotice: notice }),
      noisy.presenter,
      { cwd: '/w' },
      'fy',
    ).execute({
      mode: 'auto',
      prompt: 'go',
      fast: true,
    });
    expect(noisy.io.err).toEqual([notice]);
    expect(noisy.io.out.join('\n')).not.toContain('Started without Fast');

    const quiet = capturedPresenter();
    await new StartSessionController(new RecordingApi({ get: fleet[0] }), quiet.presenter, { cwd: '/w' }, 'fy').execute(
      {
        mode: 'auto',
        prompt: 'go',
      },
    );
    expect(quiet.io.err).toEqual([]);
  });

  test('V-0443 sends today’s start fields with today’s wire names, and a short --turn-timeout earns a note', async () => {
    const api = new RecordingApi({ get: fleet[0] });
    const { io, presenter } = capturedPresenter();
    await new StartSessionController(api, presenter, { cwd: '/w' }, 'fy').execute({
      mode: 'auto',
      prompt: 'go',
      title: 'Fix login',
      label: 'mine',
      task: '&f21',
      model: 'opus',
      effort: 'high',
      fast: false,
      remoteControl: true,
      secureBrowser: true,
      harnessFlags: ['--verbose'],
      teammateFallback: true,
      interval: 30,
      turnTimeout: 60,
      nudgeAfter: 0,
      stallKillAfter: 900,
      directMax: 200,
      maxSnapshots: 5,
    });
    expect(api.calls[0]?.args[0]).toEqual({
      folder: '/w',
      prompt: 'go',
      mode: 'auto',
      teammateFallback: true,
      title: 'Fix login',
      label: 'mine',
      task: 'F21',
      model: 'opus',
      effort: 'high',
      fast: false,
      remoteControl: true,
      secureBrowser: true,
      harnessFlags: ['--verbose'],
      intervalSeconds: 30,
      timeoutSeconds: 60,
      nudgeAfterSeconds: 0,
      killAfterSeconds: 900,
      directSendMaxChars: 200,
      maxSnapshots: 5,
    });
    expect(io.err[0]).toContain('--turn-timeout is a hard KILL timer');
  });

  test('V-0443 a numeric flag that is not a whole number at its floor, or a bad card, is refused before sending', () => {
    expect(() => buildStartRequest({ mode: 'interactive', interval: 0 }, { cwd: '/w' })).toThrow(
      '--interval must be an integer of at least 1',
    );
    expect(() => buildStartRequest({ mode: 'interactive', nudgeAfter: Number('soon') }, { cwd: '/w' })).toThrow(
      '--nudge-after must be an integer of at least 0',
    );
    expect(() => buildStartRequest({ mode: 'interactive', task: 'F0' }, { cwd: '/w' })).toThrow('&F21');
  });

  test('W-09 --purpose is sent as typed (any case) when it is on the fixed list, and refused by name otherwise', () => {
    expect(buildStartRequest({ mode: 'interactive', purpose: ' Review ' }, { cwd: '/w' })).toMatchObject({
      purpose: 'review',
    });
    expect('purpose' in buildStartRequest({ mode: 'interactive' }, { cwd: '/w' })).toBe(false);
    expect(() => buildStartRequest({ mode: 'interactive', purpose: 'chores' }, { cwd: '/w' })).toThrow(
      '--purpose must be one of comms, review, planning, implementation, other, got "chores"',
    );
  });

  test('V-0443 an auto start needs a prompt; an interactive one may start bare; with no folder it says how', () => {
    expect(() => buildStartRequest({ mode: 'auto' }, { cwd: '/w' })).toThrow(SessionCommandError);
    expect(buildStartRequest({ mode: 'interactive' }, { cwd: '/w' })).toEqual({ folder: '/w', mode: 'interactive' });
    expect(buildStartRequest({ mode: 'interactive', cwd: '/abs' }, {})).toEqual({
      folder: '/abs',
      mode: 'interactive',
    });
    expect(() => buildStartRequest({ mode: 'interactive', cwd: 'rel' }, {})).toThrow(/--cwd <absolute path>/u);
  });
});

describe('fy session', () => {
  test('V-0434 revoke-credential says what it cuts off and what it does not', async () => {
    const asked: string[] = [];
    const { io, presenter } = capturedPresenter();
    const subject = new RevokeCredentialController(
      {
        revoke: async session => {
          asked.push(`revoke ${session}`);
          return { id: 'lead', revoked: true };
        },
        state: async session => {
          asked.push(`state ${session}`);
          return 'working';
        },
      },
      presenter,
      'fy',
    );
    await subject.execute(' wren ');
    expect(asked).toEqual(['revoke wren', 'state lead']);
    expect(io.out[0]).toStartWith("revoked lead's credential");
    expect(io.out[2]).toContain('fy stop orphan lead');
    expect(await caught(subject.execute('  '))).toBeInstanceOf(SessionCommandError);
  });

  test('V-0433 V-0435 pin and unpin the named ferret and say so', async () => {
    const asked: string[] = [];
    const { io, presenter } = capturedPresenter();
    const subject = new PinAgentController(
      {
        pin: async session => {
          asked.push(`pin ${session}`);
          return { ...fleet[0]!, pinnedAt: '2026-11-01T10:00:00.000Z' as Instant };
        },
        unpin: async session => {
          asked.push(`unpin ${session}`);
          return fleet[0]!;
        },
      },
      presenter,
    );
    await subject.pin(' wren ');
    await subject.unpin('lead');
    expect(asked).toEqual(['pin wren', 'unpin lead']);
    expect(io.out).toEqual(['pinned wren (lead) to the top of the sidebar', 'unpinned wren (lead)']);
    expect(await caught(subject.pin(' '))).toBeInstanceOf(SessionCommandError);
  });
});

import { describe, expect, test } from 'bun:test';
import type { HarnessTailRecord } from '../../../../../contract/index.ts';
import { eventOfRecord } from '../../../../../daemon/adapters/session/live/harness-transcript.ts';
import type { TranscriptEvent } from '../../../../../daemon/lib/session/peers/transcript.ts';
import { MovePreflight } from '../../../../../daemon/lib/moves/preflight-service.ts';
import type { MovePane, ProcessInventoryPort } from '../../../../../daemon/lib/moves/process-inventory-port.ts';
import type { ProcessObservation } from '../../../../../daemon/lib/moves/inflight-report.ts';
import { sessionMoveModule } from '../../../../../daemon/modules/session-move.ts';
import { sessionView } from '../../../../support/daemon/session-view.ts';
import { fixedClock } from '@ferretry/kernel/testing';
import { sessionMoveNeedsForTest } from './fixture.ts';

/**
 * What the Warden reads before it moves a ferret (`blockingJobs`): the agent's own background jobs from the move's own
 * safety check. ADVISORY: it names what the report positively identifies; a pane that cannot be observed names nothing and
 * the move's own gate (the final authority) refuses it, exactly as it does without the Warden.
 */

/** A tool shell the agent launched (a `bash -c` child of the harness CLI). It proves WHO started it, not that it outlived its call. */
const toolShellRows: ProcessObservation = {
  kind: 'observed',
  processes: [
    {
      pid: 200,
      ppid: 100,
      argv: 'bash -c bun run dev',
      startedSecondsAgo: 120,
      verdict: 'unknown',
      toolShell: 200,
    },
  ],
};

/** The same shell as a Claude tool shell writing to `tasks/<id>.output`: background only if the preflight proves it outlived its call. */
const claudeShellRows: ProcessObservation = {
  kind: 'observed',
  processes: [
    {
      pid: 210,
      ppid: 100,
      argv: 'bash -c bun run dev',
      startedSecondsAgo: 120,
      verdict: 'unknown',
      toolShell: 210,
      claudeTaskId: 'task1',
    },
  ],
};

const AT_NOW = '2026-11-01T12:00:00.000Z';

function subsystem(
  observation: ProcessObservation,
  state: Readonly<Record<string, unknown>> = {},
  pane: Partial<MovePane> = {},
  records?: () => Promise<readonly TranscriptEvent[] | undefined>,
) {
  const view = sessionView('wren', {}, { status: 'rate_limited', turnState: 'your-turn', ...state });
  const inventory: ProcessInventoryPort = { collect: async () => observation };
  const needs = sessionMoveNeedsForTest({
    storage: {
      findSession: () => ({}),
      readConfig: async () => view.config,
      readState: async () => view.state,
    } as never,
    pane: () => pane as never,
    preflight: new MovePreflight(inventory, () => undefined),
    transcripts: { tail: async () => [] } as never,
    clock: fixedClock(AT_NOW),
    ...(records === undefined ? {} : { turnRecords: records }),
  });
  return sessionMoveModule.build(needs, undefined, undefined).provides;
}
const blocking = (observation: ProcessObservation, state: Readonly<Record<string, unknown>> = {}) =>
  subsystem(observation, state).blockingJobs('wren');

describe('blockingJobs', () => {
  test('does NOT name a bare tool shell: it proves who launched it, not that it outlived its call', async () => {
    expect(await blocking(toolShellRows)).toEqual([]);
  });

  test('names a Claude tool shell the preflight proved outlived its call (no turn running, at the prompt)', async () => {
    const jobs = await blocking(claudeShellRows);
    expect(jobs.map(job => job.pid)).toEqual([210]);
  });

  test('names a Claude tool shell when every open call is identified and none is this shell', async () => {
    const jobs = await blocking(claudeShellRows, { turnState: 'working', status: 'tool_running', openTools: [] });
    expect(jobs.map(job => job.pid)).toEqual([210]);
  });

  test('does NOT name a working turn’s tool shell while an open call is unidentified: the gate decides', async () => {
    // The open call's id is in no transcript tail, so it cannot be ruled in or out: foreground work is not a background job.
    const jobs = await blocking(claudeShellRows, {
      turnState: 'working',
      status: 'tool_running',
      openTools: ['toolu_unknown'],
    });
    expect(jobs).toEqual([]);
  });

  test('does NOT name a working turn’s tool shell when the session records no open calls at all', async () => {
    const jobs = await blocking(claudeShellRows, { turnState: 'working', status: 'tool_running' });
    expect(jobs).toEqual([]);
  });

  test('answers empty for a pane PROVED gone: there is nothing to block', async () => {
    expect(await blocking({ kind: 'observed', processes: [] })).toEqual([]);
  });

  test('names an app-server child with no tool shell (a `bun run dev` background job)', async () => {
    const jobs = await blocking({
      kind: 'observed',
      processes: [
        { pid: 300, ppid: 100, argv: 'bun run dev', startedSecondsAgo: 30, verdict: 'unknown', unkeptJob: true },
      ],
    });
    expect(jobs.map(job => job.pid)).toEqual([300]);
  });

  test('does not name a process it cannot positively call a job', async () => {
    const jobs = await blocking({
      kind: 'observed',
      processes: [{ pid: 301, ppid: 100, argv: 'mystery --serve', startedSecondsAgo: 30, verdict: 'unknown' }],
    });
    expect(jobs).toEqual([]);
  });

  test('answers empty, never rejects, for a pane that could not be observed: the gate refuses it', async () => {
    const jobs = await blocking({
      kind: 'unobservable',
      reason: 'the runner could not say which process the pane runs',
    });
    expect(jobs).toEqual([]);
  });
});

/** Claude at its limit asks "What do you want to do?": its turn is over there, as at its prompt, and under no other question. */
describe('blockingJobs of a ferret at the question about its limit', () => {
  const NOW = Date.parse(AT_NOW);
  const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString() as HarnessTailRecord['at'];
  const said: HarnessTailRecord = { kind: 'message', role: 'user', at: at(-3) };
  const limit = (resetsInMinutes = 60, minutes = -2): readonly HarnessTailRecord[] => [
    { kind: 'message', role: 'assistant', at: at(minutes), inputSource: 'harness' },
    { kind: 'turn', state: 'completed', at: at(minutes) },
    {
      kind: 'error',
      at: at(minutes),
      code: 'usage_limit_reached',
      notice: `The login hit its 5-hour usage limit\nuntil-ms: ${String(NOW + resetsInMinutes * 60_000)}`,
    },
  ];
  const dialog = (kind: string) => ({
    id: '0123456789abcdef',
    harness: 'claude',
    kind,
    title: 'What do you want to do?',
    options: [{ number: 1, label: 'Stop and wait for limit to reset', grantsTrust: false }],
    selected: 1,
  });
  const asking = { turnState: 'needs-input', harnessDialog: dialog('usage-limit') };
  const named = async (state: Readonly<Record<string, unknown>>, records: readonly HarnessTailRecord[] | 'unread') => {
    const read = async () => {
      if (records === 'unread') throw new Error('the file is gone');
      return records.map(record => eventOfRecord('claude', record));
    };
    return (await subsystem(claudeShellRows, state, {}, read).blockingJobs('wren')).map(job => job.pid);
  };

  test('names its job when the limit is what ended the newest turn', async () => {
    expect(await named(asking, [said, ...limit()])).toEqual([210]);
  });

  test.each([
    ['another question', { ...asking, harnessDialog: dialog('other') }],
    ['no question that could be read', { turnState: 'needs-input' }],
    ['a turn that runs', { ...asking, turnState: 'working' }],
    [
      'a question of the agent',
      { ...asking, pendingQuestion: { toolUseId: 'q', questions: [{ question: 'Which one?' }] } },
    ],
    [
      'a permission prompt',
      {
        ...asking,
        permissionRequest: {
          id: '0123456789abcdef',
          harness: 'claude',
          tool: 'Bash',
          action: 'run',
          question: 'Do you want to proceed?',
          options: [
            { number: 1, label: 'Yes', kind: 'allow' },
            { number: 2, label: 'No', kind: 'deny' },
          ],
          selected: 1,
        },
      },
    ],
  ])('names nothing under %s, whatever the record says', async (_name, state) => {
    expect(await named(state, [said, ...limit()])).toEqual([]);
  });

  test.each<[string, readonly HarnessTailRecord[] | 'unread']>([
    ['an older limit with a turn after it', [...limit(), { kind: 'turn', state: 'started', at: at(-1) }, said]],
    ['a limit with a call after it', [...limit(), { kind: 'work', at: at(-1) }]],
    ['a limit that has ended', [said, ...limit(-1)]],
    ['no limit at all', [said, { kind: 'turn', state: 'completed', at: at(-2) }]],
    ['a record that cannot be read', 'unread'],
  ])('names nothing over %s: the question alone is words on a screen', async (_name, records) => {
    expect(await named(asking, records)).toEqual([]);
  });

  test('names nothing over a limit from before its last launch', async () => {
    expect(await named({ ...asking, launchedAt: at(-1) }, [said, ...limit()])).toEqual([]);
  });

  test('names nothing where the record cannot be asked for', async () => {
    expect(await blocking(claudeShellRows, asking)).toEqual([]);
  });
});

describe('stopJobs', () => {
  const LONG = `bun run import --from ${'x'.repeat(300)}`;
  const row = { ppid: 100, startedSecondsAgo: 30 } as const;
  /** A job whose shell keeps nothing with a server below it that does, a second job, a harness helper, and a program nobody can place. */
  const tree: ProcessObservation = {
    kind: 'observed',
    processes: [
      {
        ...row,
        pid: 210,
        start: '9210',
        argv: 'bash -c cd app && x',
        verdict: 'safe_to_kill',
        toolShell: 210,
        unkeptJob: true,
      },
      { ...row, pid: 211, ppid: 210, start: '9211', argv: 'node server.js', verdict: 'unknown', toolShell: 210 },
      { ...row, pid: 300, start: '9300', argv: LONG, verdict: 'unknown', unkeptJob: true },
      { ...row, pid: 310, start: '9310', argv: 'sleep 9', verdict: 'safe_to_kill', unkeptJob: true },
      {
        ...row,
        pid: 400,
        start: '9400',
        argv: 'fy mcp serve',
        verdict: 'safe_to_kill',
        known: { kind: 'ferretry-tools', label: 'x' },
      },
      { ...row, pid: 500, start: '9500', argv: 'mystery --serve', verdict: 'unknown' },
    ],
  };
  const stopper = (left: readonly number[] = []) => {
    const ended: { readonly pid: number; readonly start?: string | undefined }[] = [];
    const moves = subsystem(
      tree,
      {},
      {
        end: async targets => {
          ended.push(...targets);
          return left;
        },
      },
    );
    return { ended, moves };
  };

  test('stops exactly the jobs the read names, by number and start, and hands back each whole command', async () => {
    const { ended, moves } = stopper();
    expect((await moves.blockingJobs('wren')).map(job => job.pid)).toEqual([210, 300]);

    const result = await moves.stopJobs('wren', async () => true);

    expect(ended).toEqual([
      { pid: 210, start: '9210' },
      { pid: 300, start: '9300' },
    ]);
    expect(result.stopped.map(job => job.command)).toEqual(['cd app && x', LONG]);
    expect(result.survivors).toEqual([]);
  });

  test('says which of them still run', async () => {
    const { moves } = stopper([300]);
    const result = await moves.stopJobs('wren', async () => true);
    expect(result.stopped.map(job => job.pid)).toEqual([210]);
    expect(result.survivors.map(job => job.pid)).toEqual([300]);
  });

  test('stops nothing when it may not any more', async () => {
    const { ended, moves } = stopper();
    expect(await moves.stopJobs('wren', async () => false)).toEqual({ stopped: [], survivors: [] });
    expect(ended).toEqual([]);
  });

  test('refuses, stopping nothing, where the runner cannot end a single process', async () => {
    await expect(subsystem(tree).stopJobs('wren', async () => true)).rejects.toThrow(/cannot be stopped one by one/u);
  });

  test('keeps the line breaks of a command the kernel gave whole', async () => {
    const moves = subsystem(
      {
        kind: 'observed',
        processes: [
          {
            ...row,
            pid: 7,
            start: '1',
            argv: 'node -e a?b',
            command: 'node -e a\nb',
            verdict: 'unknown',
            unkeptJob: true,
          },
        ],
      },
      {},
      { end: async () => [] },
    );
    const result = await moves.stopJobs('wren', async () => true);
    expect(result.stopped.map(job => job.command)).toEqual(['node -e a\nb']);
  });
});

import { describe, expect, test } from 'bun:test';
import { MovePreflight } from '../../../../../daemon/lib/moves/preflight-service.ts';
import type { ProcessInventoryPort } from '../../../../../daemon/lib/moves/process-inventory-port.ts';
import type { ProcessObservation } from '../../../../../daemon/lib/moves/inflight-report.ts';
import { sessionMoveModule } from '../../../../../daemon/modules/session-move.ts';
import { sessionView } from '../../../../support/daemon/session-view.ts';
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

function blocking(observation: ProcessObservation, state: Readonly<Record<string, unknown>> = {}) {
  const view = sessionView('wren', {}, { status: 'rate_limited', turnState: 'your-turn', ...state });
  const inventory: ProcessInventoryPort = { collect: async () => observation };
  const needs = sessionMoveNeedsForTest({
    storage: {
      findSession: () => ({}),
      readConfig: async () => view.config,
      readState: async () => view.state,
    } as never,
    pane: () => ({}) as never,
    preflight: new MovePreflight(inventory, () => undefined),
    transcripts: { tail: async () => [] } as never,
  });
  return sessionMoveModule.build(needs, undefined, undefined).provides.blockingJobs('wren');
}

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

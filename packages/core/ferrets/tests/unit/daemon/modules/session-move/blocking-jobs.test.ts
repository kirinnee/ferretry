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

/** A background job the agent's tool shell left running: a `bash -c` child of the harness CLI. */
const jobRows: ProcessObservation = {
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

function blocking(observation: ProcessObservation) {
  const view = sessionView('wren', {}, { status: 'rate_limited', turnState: 'your-turn' });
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
  test('lists the agent’s own job when the pane was read', async () => {
    const jobs = await blocking(jobRows);
    expect(jobs.map(job => job.pid)).toEqual([200]);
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

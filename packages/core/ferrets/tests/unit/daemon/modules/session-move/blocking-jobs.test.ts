import { describe, expect, test } from 'bun:test';
import { MovePreflight } from '../../../../../daemon/lib/moves/preflight-service.ts';
import type { ProcessInventoryPort } from '../../../../../daemon/lib/moves/process-inventory-port.ts';
import type { ProcessObservation } from '../../../../../daemon/lib/moves/inflight-report.ts';
import { SessionMoveError } from '../../../../../daemon/lib/runtime/mounts/session-move.ts';
import { sessionMoveModule } from '../../../../../daemon/modules/session-move.ts';
import { sessionView } from '../../../../support/daemon/session-view.ts';
import { sessionMoveNeedsForTest } from './fixture.ts';

/**
 * What the Warden reads before it moves a ferret (`blockingJobs`): the agent's own background jobs from the move's own
 * safety check. A pane it could not READ lists no processes, and that must never read as "no jobs".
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

  test('REJECTS for a pane that could not be observed, instead of answering empty', async () => {
    const failure = await blocking({
      kind: 'unobservable',
      reason: 'the runner could not say which process the pane runs',
    }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(SessionMoveError);
    expect((failure as SessionMoveError).failure).toBe('refused');
    expect((failure as Error).message).toContain('the runner could not say which process the pane runs');
  });
});

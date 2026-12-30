import { describe, expect, test } from 'bun:test';
import { MovePreflight } from '../../../../daemon/lib/moves/preflight-service.ts';
import { SessionConfigSchema, type SessionTurnState } from '../../../../daemon/lib/protocol/session.ts';
import type { SessionStatus } from '../../../../daemon/lib/protocol/session-base.ts';
import { SessionMoveError } from '../../../../daemon/lib/runtime/mounts/session-move.ts';
import type { SessionId } from '../../../../daemon/lib/session-id.ts';
import { type RestartContext, restartInPlace } from '../../../../daemon/modules/restart-in-place.ts';
import { launchConfig } from '../session/launch/support.ts';

/** A program nobody can call safe to end keeps the ferret where it is; whether a turn of it runs decides if that is only "not now". */
async function refusedWith(status: SessionStatus, turnState: SessionTurnState): Promise<SessionMoveError> {
  const pane = {} as never;
  const preflight = new MovePreflight(
    {
      collect: async () => ({ kind: 'observed', processes: [{ pid: 9, argv: 'mystery --serve', verdict: 'unknown' }] }),
    },
    () => undefined,
  );
  const ctx = {
    preflight,
    inspect: async () =>
      await preflight.inspect({ sessionId: 's1', harness: 'claude', pane, status, turnState, turn: 3, openTools: [] }),
    refused: async () => undefined,
    restart: { record: () => ({ runtime: 'rt', harness: 'claude-code', handle: '%1' }) },
  } as unknown as RestartContext;
  const config = SessionConfigSchema.parse(launchConfig());
  const error = await restartInPlace(ctx, 's1' as SessionId, { agent: 'rt', origin: 'owner' } as never, config).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof SessionMoveError)) throw new Error(`not refused by the gate: ${String(error)}`);
  return error;
}

describe('a move the safety check refuses', () => {
  test('says that the ferret was working while a turn of it ran', async () => {
    expect(await refusedWith('running', 'working')).toMatchObject({ failure: 'refused', atWork: true });
  });

  test.each<[SessionStatus, SessionTurnState]>([
    // `running` is also what a ferret at its prompt reads.
    ['running', 'your-turn'],
    ['running', 'needs-input'],
    ['rate_limited', 'your-turn'],
  ])('does not say so of one that rests (%s, %s)', async (status, turnState) => {
    expect(await refusedWith(status, turnState)).toMatchObject({ failure: 'refused', atWork: false });
  });
});

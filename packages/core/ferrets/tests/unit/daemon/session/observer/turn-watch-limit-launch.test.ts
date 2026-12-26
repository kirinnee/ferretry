import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { FerretId, FerretRecord, HarnessTailRecord } from '../../../../../contract/index.ts';
import { FakeRunner, T0 as RECORD_T0 } from '../../../../../contract/testing/index.ts';
import { eventOfRecord } from '../../../../../daemon/adapters/session/live/harness-transcript.ts';
import { buildTurnWatch } from '../../../../../daemon/modules/turn-watch.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import { memoryStorage, sessionConfig } from '../../../../support/daemon/storage.ts';

/**
 * A ferret just MOVED to a free login: the end of its transcript file still shows the old login's limit until somebody writes.
 * Nothing writes a launch time into state.json in 5.0; a launch is recorded in the ferret's RECORD (`launches[].at`), and the turn
 * watch reads it from there. Through the real watch, over a state.json WITHOUT launchedAt: a launch AFTER the limit records
 * nothing, a launch BEFORE it records the limit, once.
 */

const NOW = '2026-11-08T10:00:00.000Z';
const LIMIT_AT = Date.parse(NOW) - 2 * 3_600_000;
const RESET_MS = Date.parse(NOW) + 3 * 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString() as HarnessTailRecord['at'];

const LIMITED_TAIL = {
  tail: async () => ({
    kind: 'read' as const,
    events: (
      [
        { kind: 'message', role: 'user', at: iso(LIMIT_AT - 1_000) },
        { kind: 'turn', state: 'completed', at: iso(LIMIT_AT) },
        {
          kind: 'error',
          at: iso(LIMIT_AT),
          code: 'usage_limit_reached',
          notice: `The login hit its 5-hour usage limit\nuntil-ms: ${RESET_MS}`,
        },
      ] satisfies HarnessTailRecord[]
    ).map(record => eventOfRecord('claude', record)),
  }),
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The session document as the checks read it: its status and the quota's notice and reset. */
interface Doc {
  readonly status?: string;
  readonly quota?: { readonly limitNotice?: string; readonly retryAt?: number };
}
const read = async (
  storage: { readState: (id: ReturnType<typeof parseSessionId>) => Promise<unknown> },
  id: ReturnType<typeof parseSessionId>,
): Promise<Doc> => (await storage.readState(id)) as Doc;

describe('a limit at the end of a transcript, judged against the launch the ferret record holds', () => {
  const setup = async (launchedAtMs: number) => {
    const made = await memoryStorage({ clock: { now: () => NOW } });
    cleanups.push(async () => await made.storage.close());
    const id = parseSessionId('moved-1');
    await made.storage.writeConfig(id, sessionConfig(id));
    // state.json carries NO launch time: that is what 5.0 writes
    await made.storage.writeState(id, { id, status: 'running', turn: 1, turnState: 'your-turn', turnStateAt: NOW });
    const runner = new FakeRunner();
    const record = {
      format: 1,
      id: id as unknown as FerretId,
      name: 'moved-1',
      role: 'lead',
      harness: 'claude-code',
      runner: 'tmux',
      folder: '/work/moved-1',
      state: 'working',
      handle: runner.adoptable(id as unknown as FerretId),
      createdAt: RECORD_T0,
      stateAt: RECORD_T0,
      launchCount: 1,
      launches: [{ at: iso(launchedAtMs), login: 'login-b', fresh: false }],
    } as unknown as FerretRecord;
    let nowMs = Date.parse(NOW);
    const { host } = buildTurnWatch({
      storage: made.storage,
      tail: LIMITED_TAIL,
      record: () => record,
      runner: () => runner,
      turnObserved: async () => undefined,
      clock: { now: () => new Date(nowMs).toISOString() },
      every: () => () => undefined,
      yieldToLoop: async () => undefined,
      log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    } as never);
    const look = async (): Promise<void> => {
      await host.turns.run();
      nowMs += 2_000;
    };
    return { id, storage: made.storage, look };
  };

  it('should record NOTHING for a launch after the limit (the file still ends on the old login’s limit)', async () => {
    // Arrange
    const { id, storage, look } = await setup(LIMIT_AT + 30 * 60_000);

    // Act
    await look();
    await look();

    // Assert
    const state = await read(storage, id);
    should(state.status).equal('running');
    should(state.quota).be.undefined();
  });

  it('should record the limit, once, with its reset time, for a launch before it', async () => {
    // Arrange
    const { id, storage, look } = await setup(LIMIT_AT - 3_600_000);

    // Act
    await look();
    const first = await read(storage, id);
    await look();
    const second = await read(storage, id);

    // Assert
    should(first.status).equal('rate_limited');
    should(first.quota?.limitNotice).equal('The login hit its 5-hour usage limit');
    should(first.quota?.retryAt).equal(RESET_MS);
    should(second).deepEqual(first);
  });
});

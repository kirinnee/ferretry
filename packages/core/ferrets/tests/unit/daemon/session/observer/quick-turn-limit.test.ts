import { describe, expect, test } from 'bun:test';
import type { JsonValue } from '@ferretry/std';
import type { HarnessTailRecord } from '../../../../../contract/index.ts';
import { eventOfRecord } from '../../../../../daemon/adapters/session/live/harness-transcript.ts';
import { recordTurnChange } from '../../../../../daemon/adapters/session/observer/session-observation-applier.ts';
import { promptOf } from '../../../../../daemon/lib/ferrets/prompt.ts';
import type { SessionState } from '../../../../../daemon/lib/protocol/session.ts';
import type { SessionId } from '../../../../../daemon/lib/session-id.ts';
import { PacedTurnWatcher, type PacedTurnPorts } from '../../../../../daemon/lib/session/observer/turn-watch.ts';
import { turnFactsOf } from '../../../../../daemon/lib/session/observer/turn.ts';

/**
 * A ferret stands at a usage limit, and then a turn goes through that begins and ends between two looks: the recorded turn is `your-turn`
 * before and after, so nothing used to let the limit go, and the ferret read as limited for as long as no longer turn came. The rows drive
 * the watch over one document that the host's own writer writes. Times are seconds of one made-up hour.
 */
const T = Date.parse('2026-11-08T10:00:00.000Z');
const ID = 'mxqtl001-abcdef01' as SessionId;
const NOTICE = 'The login hit its 5-hour usage limit';
const at = (second: number) => new Date(T + second * 1_000).toISOString() as HarnessTailRecord['at'];
const turn = (second: number): HarnessTailRecord[] => [
  { kind: 'message', role: 'user', at: at(second) },
  { kind: 'message', role: 'assistant', at: at(second) },
  { kind: 'turn', state: 'completed', at: at(second) },
];
/** A turn the harness ended on the limit, which resets at `reset`. */
const refused = (second: number, reset: number, code = 'usage_limit_reached'): HarnessTailRecord[] => [
  { kind: 'message', role: 'user', at: at(second) },
  { kind: 'message', role: 'assistant', at: at(second), inputSource: 'harness' },
  { kind: 'turn', state: 'completed', at: at(second) },
  { kind: 'error', at: at(second), code, notice: `${NOTICE}\nuntil-ms: ${String(T + reset * 1_000)}` },
];

interface Seen {
  readonly status: string;
  readonly limit: string | undefined;
  readonly written: number;
}

/** One ferret under the watch: `look` is one tick at that second over what its transcript says then. */
function watched(start: Partial<SessionState> = {}) {
  let doc = { status: 'running', turn: 1, turnState: 'your-turn', turnStateAt: at(-60), ...start } as SessionState;
  let now = T;
  let sees: readonly HarnessTailRecord[] | undefined;
  let written = 0;
  /** What a hearer of a passed turn read at that moment. */
  const heard: string[] = [];
  const ports: PacedTurnPorts = {
    sessions: async () => [{ id: ID, state: turnFactsOf(doc) }],
    transcript: async () => sees?.map(record => eventOfRecord('claude', record)),
    pane: async () => ({ working: false, atPrompt: true, permission: false }),
    record: async (id, change, when) =>
      await recordTurnChange(
        {
          updateState: async (_id, update) => {
            doc = (await update(doc as unknown as JsonValue)) as unknown as SessionState;
            return doc as unknown as JsonValue;
          },
          append: async () => {
            written += 1;
          },
        } as unknown as Parameters<typeof recordTurnChange>[0],
        id,
        change,
        when,
      ),
    passed: () => void heard.push(doc.status),
    clock: { now: () => new Date(now).toISOString() },
    yieldToLoop: async () => {},
  };
  const watch = new PacedTurnWatcher(ports);
  const look = async (second: number, records: readonly HarnessTailRecord[] | undefined): Promise<Seen> => {
    now = T + second * 1_000;
    sees = records;
    written = 0;
    watch.wake(ID);
    await watch.tick();
    return { status: doc.status, limit: promptOf(doc, text => text).limit?.notice, written };
  };
  return { look, heard, document: () => doc };
}

const OLD = turn(-60);
const LIMITED = [...OLD, ...refused(4, 3_000)];
const STANDS = { status: 'rate_limited', limit: NOTICE };
const FREE = { status: 'running', limit: undefined };

describe('a quick turn after a usage limit', () => {
  test('lets the limit go, once, and whoever hears of that turn reads it gone', async () => {
    const ferret = watched();
    await ferret.look(0, OLD);
    expect(await ferret.look(10, LIMITED)).toEqual({ ...STANDS, written: 1 });
    expect(await ferret.look(20, LIMITED)).toEqual({ ...STANDS, written: 0 });
    const gone = [...LIMITED, ...turn(23)];
    expect(await ferret.look(30, gone)).toEqual({ ...FREE, written: 1 });
    expect(await ferret.look(32, gone)).toEqual({ ...FREE, written: 0 });
    expect(await ferret.look(40, gone)).toEqual({ ...FREE, written: 0 });
    // The turn that met the limit was a quick one too: told when the limit stood, and the next one when it was gone.
    expect(ferret.heard).toEqual(['rate_limited', 'running']);
    expect(ferret.document().quota).toBeUndefined();
  });

  test('lets the limit of one model go as well', async () => {
    const ferret = watched();
    const limited = [...OLD, ...refused(4, 3_000, 'usage_limit_model')];
    await ferret.look(0, OLD);
    expect((await ferret.look(10, limited)).status).toBe('rate_limited');
    expect(await ferret.look(20, [...limited, ...turn(13)])).toEqual({ ...FREE, written: 1 });
  });

  test('lets go a limit that was written before the daemon started, which this watch never saw', async () => {
    const ferret = watched({ status: 'rate_limited', quota: { atLimit: true, limitNotice: NOTICE } });
    expect(await ferret.look(10, LIMITED)).toMatchObject(STANDS);
    expect(await ferret.look(20, [...LIMITED, ...turn(13)])).toEqual({ ...FREE, written: 1 });
  });

  test('takes away the notice a message left behind when it set the ferret running', async () => {
    const ferret = watched({ quota: { atLimit: true, limitNotice: NOTICE } });
    await ferret.look(10, LIMITED);
    await ferret.look(20, [...LIMITED, ...turn(13)]);
    expect(ferret.document().quota).toBeUndefined();
  });

  test('that meets the limit again leaves it standing', async () => {
    const ferret = watched();
    await ferret.look(0, OLD);
    await ferret.look(10, LIMITED);
    expect(await ferret.look(20, [...LIMITED, ...refused(13, 3_000)])).toMatchObject(STANDS);
    expect(await ferret.look(30, [...LIMITED, ...refused(13, 3_000)])).toEqual({ ...STANDS, written: 0 });
  });

  test('that met the limit again, looked at only after the reset, is no turn that went through', async () => {
    const ferret = watched();
    await ferret.look(0, OLD);
    await ferret.look(10, LIMITED);
    expect(await ferret.look(4_000, [...LIMITED, ...refused(2_990, 3_000)])).toEqual({ ...STANDS, written: 0 });
  });
});

describe('a limit with no turn after it', () => {
  test('stands when its reset passes: the Warden sets that ferret going, and finds it by this', async () => {
    const ferret = watched();
    await ferret.look(0, OLD);
    await ferret.look(10, LIMITED);
    for (const second of [2_990, 3_010, 3_020, 9_000])
      expect(await ferret.look(second, LIMITED)).toEqual({ ...STANDS, written: 0 });
    expect(ferret.document().quota?.retryAt).toBe(T + 3_000_000);
    // And when it goes on, with a turn nobody saw at work, the limit is over.
    expect(await ferret.look(9_010, [...LIMITED, ...turn(9_003)])).toEqual({ ...FREE, written: 1 });
  });

  test('stands while the transcript cannot be read, and the turn is heard of once it can', async () => {
    const ferret = watched();
    await ferret.look(0, OLD);
    await ferret.look(10, LIMITED);
    expect(await ferret.look(20, undefined)).toEqual({ ...STANDS, written: 0 });
    expect(await ferret.look(30, undefined)).toEqual({ ...STANDS, written: 0 });
    expect(await ferret.look(40, [...LIMITED, ...turn(33)])).toEqual({ ...FREE, written: 1 });
  });
});

test('a quick turn of a ferret at no limit writes nothing', async () => {
  const ferret = watched();
  await ferret.look(0, OLD);
  expect(await ferret.look(10, [...OLD, ...turn(3)])).toEqual({ ...FREE, written: 0 });
  expect(ferret.heard).toEqual(['running']);
});

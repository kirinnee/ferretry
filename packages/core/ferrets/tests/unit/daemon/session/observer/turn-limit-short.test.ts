import { describe, it } from 'bun:test';
import should from 'should';
import type { HarnessTailRecord } from '../../../../../contract/index.ts';
import { eventOfRecord } from '../../../../../daemon/adapters/session/live/harness-transcript.ts';
import { stepTurn, type TurnFacts, type TurnLook } from '../../../../../daemon/lib/session/observer/index.ts';
import { limitPatch } from '../../../../../daemon/lib/session/peers/turn.ts';

/**
 * A message to a login that is ALREADY full: Claude writes the limit 0.1 s after the message, so the turn begins and ends between
 * two looks (your-turn to your-turn) and the limit used to be thrown away with no change. These rows are the rule that replaces it:
 * the limit rides on the observation like the sign-in hint, a look that sees it for the first time records it ONCE, and a limit
 * that is not one of now (older than the launch, or past its own reset) records nothing.
 */

const T0 = Date.parse('2026-12-25T06:31:52.353Z');
const iso = (ms: number): HarnessTailRecord['at'] => new Date(ms).toISOString() as HarnessTailRecord['at'];
const RESET = Date.parse('2026-12-25T09:19:13.000Z');
const NOTICE = 'The login hit its 5-hour usage limit';

const message: HarnessTailRecord = { kind: 'message', role: 'user', at: iso(T0) };
const settled = (at: number): HarnessTailRecord[] => [
  { kind: 'message', role: 'assistant', at: iso(at) },
  { kind: 'turn', state: 'completed', at: iso(at) },
];
/** What the Claude tail says for a turn that ended on the limit, with the reset it names (its second line). */
const limited = (at: number, resetMs: number | null = RESET): HarnessTailRecord[] => [
  { kind: 'turn', state: 'completed', at: iso(at) },
  {
    kind: 'error',
    at: iso(at),
    code: 'usage_limit_reached',
    notice: resetMs === null ? NOTICE : `${NOTICE}\nuntil-ms: ${resetMs}`,
  },
];

const look = (records: readonly HarnessTailRecord[], nowMs?: number): TurnLook => ({
  transcript: records.map(record => eventOfRecord('claude', record)),
  pane: undefined,
  ...(nowMs === undefined ? {} : { nowMs }),
});

const YOUR_TURN: TurnFacts = { status: 'running', turn: 1, turnState: 'your-turn' };
const WORKING: TurnFacts = { status: 'running', turn: 1, turnState: 'working' };

describe('a message to a login that is already full (the turn begins and ends between two looks)', () => {
  it('should record the limit ONCE: the look that first sees it changes, the look after it does not', () => {
    // Arrange: the look before: the ferret waits for a message; the next look: the message and the limit 0.1 s after it
    const before = stepTurn(YOUR_TURN, undefined, look([...settled(T0 - 20_000)], T0));
    const tail = [...settled(T0 - 20_000), message, ...limited(T0 + 116)];

    // Act
    const first = stepTurn(YOUR_TURN, before.observation, look(tail, T0 + 2_000));
    const second = stepTurn(YOUR_TURN, first.observation, look(tail, T0 + 4_000));

    // Assert
    should(first.change?.limit?.notice).equal(NOTICE);
    should(first.change?.to).equal('your-turn');
    should(second.change).be.undefined();
  });

  it('should mark the ferret limited, with the reset time the record names', () => {
    // Arrange
    const before = stepTurn(YOUR_TURN, undefined, look([...settled(T0 - 20_000)], T0));
    const first = stepTurn(
      YOUR_TURN,
      before.observation,
      look([...settled(T0 - 20_000), message, ...limited(T0 + 116)], T0 + 2_000),
    );

    // Act
    const patch = limitPatch({ status: 'running' }, undefined, T0 + 2_000, {
      limit: first.change?.limit,
      to: first.change?.to,
    });

    // Assert
    should(patch?.status).equal('rate_limited');
    should(patch?.quota?.limitNotice).equal(NOTICE);
    should(patch?.quota?.retryAt).equal(RESET);
  });

  it('should still record a limit that comes after 40 s of work ONCE, never twice', () => {
    // Arrange: the turn was seen working, then ended on the limit
    const working = stepTurn(WORKING, undefined, look([message], T0));
    const tail = [message, ...limited(T0 + 40_000)];

    // Act: the look that sees the turn end is not yet sure of it; the next confirms it and records the limit
    const first = stepTurn(WORKING, working.observation, look(tail, T0 + 42_000));
    const second = stepTurn(WORKING, first.observation, look(tail, T0 + 44_000));
    const third = stepTurn(YOUR_TURN, second.observation, look(tail, T0 + 46_000));

    // Assert
    should(first.change).be.undefined();
    should(second.change?.to).equal('your-turn');
    should(second.change?.limit?.notice).equal(NOTICE);
    should(third.change).be.undefined();
  });

  it('should NOT mark a moved ferret limited because the file still ends on the old limit (older than the launch)', () => {
    // Arrange: the old login's limit is the end of the file; the ferret was launched on a new login 30 minutes after it
    const launched = new Date(T0 + 30 * 60_000).toISOString();
    const facts: TurnFacts = { ...YOUR_TURN, launchedAt: launched as TurnFacts['launchedAt'] };
    const tail = [message, ...limited(T0 + 116)];

    // Act
    const step = stepTurn(facts, undefined, look(tail, T0 + 31 * 60_000));

    // Assert
    should(step.change?.limit).be.undefined();
    should(step.observation?.limitKey).be.undefined();
  });

  it('should NOT record a limit whose own reset has passed', () => {
    // Arrange: the same limit at the file end, but its reset (9:19) is behind the clock
    const tail = [message, ...limited(T0 + 116)];

    // Act
    const step = stepTurn(YOUR_TURN, undefined, look(tail, RESET + 60_000));

    // Assert
    should(step.change?.limit).be.undefined();
  });

  it('should keep a limit that names no reset (nothing can be proved past)', () => {
    // Arrange
    const before = stepTurn(YOUR_TURN, undefined, look([...settled(T0 - 20_000)], T0));
    const tail = [...settled(T0 - 20_000), message, ...limited(T0 + 116, null)];

    // Act
    const step = stepTurn(YOUR_TURN, before.observation, look(tail, T0 + 2_000));

    // Assert
    should(step.change?.limit?.retryAt).be.undefined();
  });
});

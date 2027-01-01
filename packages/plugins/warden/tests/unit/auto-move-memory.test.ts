import { describe, expect, it } from 'bun:test';
import { settleLimitStops } from '../../daemon/lib/auto-move-limit-stop.ts';
import { settle } from '../../daemon/lib/auto-move-memory.ts';
import { type AutoMoveSessionMemory, EMPTY_AUTO_MOVE_MEMORY, parseAutoMoveMemory } from '../../daemon/lib/auto-move.ts';

const NOW = Date.parse('2026-12-30T08:00:00.000Z');
const THEN = new Date(NOW - 60_000).toISOString();

/** Everything that can be remembered of a ferret. A field that is added has to be written here, or this does not compile. */
const EVERYTHING: Required<AutoMoveSessionMemory> = {
  moves: [THEN],
  stay: { from: 'a', since: THEN },
  vetoTold: 'rate_limited|a|limit',
  stoppedJobs: [{ pid: 7, command: 'make watch' }],
  asked: { at: THEN, trigger: 'rate_limited', from: 'a' },
  held: 'rate_limited|a|owner',
  retry: { key: 'rate_limited|a|retry', after: NOW - 1 },
  failedMoves: { key: 'rate_limited|a|1', logins: ['b'], count: 1 },
  atWork: { key: 'rate_limited|a|at_work', since: NOW, last: NOW },
  launchReadHold: { key: 'rate_limited|a|launch_unread', looks: 1, since: NOW, told: false },
  proposed: { at: THEN, trigger: 'rate_limited', from: 'a' },
  landed: {
    on: 'b',
    reason: 'its new turn could not be typed',
    because: 'a hit its usage limit',
    at: THEN,
    tries: 0,
    others: 0,
    subject: { id: 'f', agent: 'a', harness: 'claude', mode: 'auto', trigger: 'rate_limited' },
  },
  resumed: THEN,
  waiting: THEN,
};
/** What is over once the ferret stands at no limit and on another login (its explained No went with the old stay). Every other field stays. */
const OVER = [
  ...['vetoTold', 'asked', 'atWork', 'held', 'retry', 'failedMoves', 'launchReadHold', 'proposed', 'landed', 'resumed'],
  'waiting',
];

describe('what is remembered of a ferret when its marks end', () => {
  it('takes out by name what is over, and keeps every other field', () => {
    const memory = { ...EMPTY_AUTO_MOVE_MEMORY, sessions: { f: EVERYTHING } };
    expect(parseAutoMoveMemory(memory)?.sessions.f).toEqual(EVERYTHING);

    const after = settle(memory, [], false, new Map([['f', 'a-new-login']]), NOW).sessions.f;

    expect(Object.keys(after ?? {}).sort()).toEqual(
      Object.keys(EVERYTHING)
        .filter(field => !OVER.includes(field))
        .sort(),
    );
    expect(after).toMatchObject({ moves: [THEN], stoppedJobs: [{ pid: 7, command: 'make watch' }] });
  });

  it('puts back the episode alone when the end of a limit could not be written down: what was counted and told since stands', async () => {
    const before = { ...EMPTY_AUTO_MOVE_MEMORY, sessions: { f: { ...EVERYTHING, moves: [] } } };
    const after = { ...EMPTY_AUTO_MOVE_MEMORY, sessions: { f: { moves: [THEN] } } };
    const ladder = (settled: () => Promise<void>) => ({ report: async () => ({ id: 1 }), settle: settled });

    const failed = await settleLimitStops(
      ladder(async () => await Promise.reject(new Error('off'))),
      before,
      after,
    );

    expect(failed.sessions.f).toEqual({ moves: [THEN], failedMoves: EVERYTHING.failedMoves });
    expect(
      await settleLimitStops(
        ladder(async () => {}),
        before,
        after,
      ),
    ).toEqual(after);
  });
});

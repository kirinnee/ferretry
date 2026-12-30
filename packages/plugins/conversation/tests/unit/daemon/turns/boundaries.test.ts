import { describe, expect, it } from 'bun:test';
import { type TurnBoundary, TurnBoundaries } from '../../../../daemon/turns/lib/boundaries.ts';
import { wroteBetween } from '../../../../daemon/turns/lib/launch-round.ts';

const build = () => {
  const ended: TurnBoundary[] = [];
  return { boundaries: new TurnBoundaries(boundary => void ended.push(boundary)), ended };
};

describe('TurnBoundaries', () => {
  it('names the round a ferret is in the middle of, and none once it stops working', () => {
    const { boundaries } = build();
    expect(boundaries.current('f1')).toBeUndefined();
    boundaries.look('f1', 'working', 't1');
    boundaries.look('f1', 'working', 't2');
    expect(boundaries.current('f1')).toBe('t1');
    boundaries.look('f1', 'idle', 't3');
    expect(boundaries.current('f1')).toBeUndefined();
  });

  it('ends a round as completed when the ferret goes idle, and as failed when it stops', () => {
    const { boundaries, ended } = build();
    boundaries.look('f1', 'working', 't1');
    boundaries.look('f1', 'idle', 't2');
    boundaries.look('f2', 'working', 't3');
    boundaries.look('f2', 'stopped', 't4');
    expect(ended).toEqual([
      { ferret: 'f1', turn: 't1', outcome: 'completed', endedAt: 't2' },
      { ferret: 'f2', turn: 't3', outcome: 'failed', endedAt: 't4' },
    ]);
  });

  it('ends an interrupted round as interrupted however the ferret then settles, for that round only', () => {
    const { boundaries, ended } = build();
    boundaries.look('f1', 'working', 't1');
    boundaries.markInterrupted('f1');
    boundaries.look('f1', 'stopped', 't2');
    boundaries.look('f1', 'working', 't3');
    boundaries.look('f1', 'idle', 't4');
    expect(ended.map(each => each.outcome)).toEqual(['interrupted', 'completed']);
  });

  it('ends nothing for a look at a ferret that was not working, or that is only starting', () => {
    const { boundaries, ended } = build();
    boundaries.look('f1', 'idle', 't1');
    boundaries.look('f1', 'stopped', 't2');
    boundaries.look('f1', 'working', 't3');
    boundaries.look('f1', 'starting', 't4');
    expect(ended).toEqual([]);
  });
});

describe('a round that began with a launch', () => {
  const launched = (wrote: () => Promise<boolean>) => {
    const ended: TurnBoundary[] = [];
    const asked: string[][] = [];
    const boundaries = new TurnBoundaries(
      boundary => void ended.push(boundary),
      async (...window) => {
        asked.push(window);
        return await wrote();
      },
    );
    boundaries.look('f1', 'starting', 't1');
    boundaries.look('f1', 'working', 't2');
    return { boundaries, ended, asked };
  };

  it('should end only when something was written since the launch began', async () => {
    const silent = launched(async () => false);
    silent.boundaries.look('f1', 'idle', 't3');
    await Bun.sleep(0);
    expect([silent.ended, silent.asked]).toEqual([[], [['f1', 't1', 't3']]]);
    expect(silent.boundaries.current('f1')).toBeUndefined();
    // Its first message comes now: an ordinary round, told at once and asked about by nobody.
    silent.boundaries.look('f1', 'working', 't4');
    silent.boundaries.look('f1', 'idle', 't5');
    expect(silent.ended).toEqual([{ ferret: 'f1', turn: 't4', outcome: 'completed', endedAt: 't5' }]);
    expect(silent.asked).toHaveLength(1);

    const spoken = launched(async () => true);
    spoken.boundaries.look('f1', 'idle', 't3');
    await Bun.sleep(0);
    expect(spoken.ended).toEqual([{ ferret: 'f1', turn: 't2', outcome: 'completed', endedAt: 't3' }]);
  });

  it('should end once, also when it was so short that no look saw the ferret at work', async () => {
    let wrote = false;
    const short = launched(async () => wrote);
    short.boundaries.look('f1', 'idle', 't3');
    await Bun.sleep(0);
    // A report before anything was written ends nothing.
    short.boundaries.reported('f1', 't4');
    await Bun.sleep(0);
    expect(short.ended).toEqual([]);
    wrote = true;
    short.boundaries.reported('f1', 't5');
    short.boundaries.look('f1', 'idle', 't6');
    await Bun.sleep(0);
    short.boundaries.reported('f1', 't7');
    await Bun.sleep(0);
    expect(short.ended).toEqual([{ ferret: 'f1', turn: 't2', outcome: 'completed', endedAt: 't5' }]);
  });

  it('should leave a round that was seen at work to the looks, whatever is reported', async () => {
    const seen = launched(async () => true);
    seen.boundaries.reported('f1', 't2');
    await Bun.sleep(0);
    expect([seen.ended, seen.asked]).toEqual([[], []]);
    const silent = launched(async () => false);
    silent.boundaries.look('f1', 'idle', 't3');
    silent.boundaries.look('f1', 'working', 't4');
    silent.boundaries.reported('f1', 't5');
    silent.boundaries.look('f1', 'idle', 't6');
    await Bun.sleep(0);
    expect(silent.ended).toEqual([{ ferret: 'f1', turn: 't4', outcome: 'completed', endedAt: 't6' }]);
  });

  it('should be told of nobody who is gone meanwhile', async () => {
    const gone = launched(async () => true);
    gone.boundaries.look('f1', 'idle', 't3');
    gone.boundaries.forget('f1');
    await Bun.sleep(0);
    expect(gone.ended).toEqual([]);
  });

  it('should be told when the conversation cannot be read, and at once when it was stopped or interrupted', async () => {
    const unread = launched(async () => {
      throw new Error('unread');
    });
    unread.boundaries.look('f1', 'idle', 't3');
    await Bun.sleep(0);
    expect(unread.ended.map(each => each.outcome)).toEqual(['completed']);
    const died = launched(async () => false);
    died.boundaries.look('f1', 'stopped', 't3');
    const halted = launched(async () => false);
    halted.boundaries.markInterrupted('f1');
    halted.boundaries.look('f1', 'idle', 't3');
    expect([died.ended[0]?.outcome, halted.ended[0]?.outcome]).toEqual(['failed', 'interrupted']);
    expect([died.asked, halted.asked]).toEqual([[], []]);
  });

  it('should be asked again after every launch, a move or a revive too', async () => {
    const twice = launched(async () => false);
    twice.boundaries.look('f1', 'idle', 't3');
    twice.boundaries.look('f1', 'starting', 't4');
    twice.boundaries.look('f1', 'working', 't5');
    twice.boundaries.look('f1', 'idle', 't6');
    await Bun.sleep(0);
    expect(twice.asked).toEqual([
      ['f1', 't1', 't3'],
      ['f1', 't4', 't6'],
    ]);
    expect(twice.ended).toEqual([]);
  });
});

describe('what was written from a launch to the first idle look', () => {
  const [since, until] = ['2027-01-04T20:00:00.000Z', '2027-01-04T20:00:05.000Z'];
  const inside = '2027-01-04T20:00:02.000Z';
  const said = (role: string, text: string, more: object = {}) => ({
    kind: 'message' as const,
    role,
    text,
    timestamp: inside,
    ...more,
  });

  it('should be a round when somebody asked, the model answered or a tool ran', () => {
    for (const event of [
      said('user', 'Look at the gate.'),
      said('assistant', 'It is open.'),
      { kind: 'tool-call' as const, role: 'assistant', timestamp: inside },
      said('user', 'At the very start.', { timestamp: since }),
    ])
      expect([event, wroteBetween([event], since, until)]).toEqual([event, true]);
  });

  it('should be none when only the old conversation, a later message or the opening of the tool stands there', () => {
    for (const event of [
      said('assistant', 'Done yesterday.', { timestamp: '2027-01-03T20:00:00.000Z' }),
      said('user', 'Its first message.', { timestamp: '2027-01-04T20:00:07.000Z' }),
      { kind: 'message' as const, role: 'user', text: 'Without a time.' },
      said('user', '<environment_context>a folder</environment_context>'),
      said('user', '# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>...</INSTRUCTIONS>'),
      said('user', 'A note of its own.', { inputSource: 'harness' }),
    ])
      expect([event, wroteBetween([event], since, until)]).toEqual([event, false]);
    expect(wroteBetween([], since, until)).toBe(false);
  });
});

describe('TurnBoundaries.forget', () => {
  it('forgets a ferret that is gone, with the round it was in and an interrupt owed to it', () => {
    const { boundaries, ended } = build();
    boundaries.look('f1', 'working', 't1');
    boundaries.markInterrupted('f1');
    boundaries.forget('f1');
    expect(boundaries.current('f1')).toBeUndefined();
    boundaries.look('f1', 'idle', 't2');
    boundaries.look('f1', 'working', 't3');
    boundaries.look('f1', 'idle', 't4');
    expect(ended).toEqual([{ ferret: 'f1', turn: 't3', outcome: 'completed', endedAt: 't4' }]);
  });
});

const run = () => {
  const ended: TurnBoundary[] = [];
  return { ended, bounds: new TurnBoundaries(boundary => ended.push(boundary)) };
};

describe('an interrupt marks only the round in progress', () => {
  it('a stop during a working round ends that round as interrupted', () => {
    const { ended, bounds } = run();
    bounds.look('f1', 'working', 't1');
    bounds.markInterrupted('f1');
    bounds.look('f1', 'idle', 't2');
    expect(ended).toEqual([{ ferret: 'f1', turn: 't1', outcome: 'interrupted', endedAt: 't2' }]);
  });

  it('a stop at an idle ferret leaves nothing behind: its NEXT round, nobody stopped, ends completed', () => {
    const { ended, bounds } = run();
    bounds.look('f1', 'idle', 't1');
    // No look follows the stop (an idle ferret's state does not change), so a mark would wait for the next round.
    bounds.markInterrupted('f1');
    bounds.look('f1', 'working', 't2');
    bounds.look('f1', 'idle', 't3');
    expect(ended).toEqual([{ ferret: 'f1', turn: 't2', outcome: 'completed', endedAt: 't3' }]);
  });

  it('a stop at a ferret never looked at marks nothing', () => {
    const { ended, bounds } = run();
    bounds.markInterrupted('f1');
    bounds.look('f1', 'working', 't1');
    bounds.look('f1', 'stopped', 't2');
    expect(ended).toEqual([{ ferret: 'f1', turn: 't1', outcome: 'failed', endedAt: 't2' }]);
  });
});

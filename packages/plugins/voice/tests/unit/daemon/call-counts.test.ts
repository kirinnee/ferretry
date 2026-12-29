import { describe, expect, test } from 'bun:test';
import { CallTally } from '../../../daemon/lib/stream/call-counts.ts';
import { wayOf } from '../../../daemon/lib/stream/accept.ts';
import { logCallCounts, NOT_KNOWN } from '../../../daemon/lib/stream/end-log.ts';

const none = { gaps: 0, longestGapMs: 0, gapMs: 0, pauses: 0, pauseMs: 0, unseen: 0 };

const logOf = (tally: CallTally) => {
  const lines: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
  const parts = {
    streamId: 's1',
    log: {
      info: (message: string, fields?: Record<string, string | number | boolean>) => lines.push({ message, fields }),
    },
  };
  logCallCounts(parts, tally.counts(), { way: 'relay', cpus: 4 });
  return lines;
};

describe('the line of counts at the end of a call', () => {
  test('no sound made: no engine, no first sound, nothing counted, and no holes known', () => {
    const tally = new CallTally();
    expect(tally.counts()).toMatchObject({
      pieces: 0,
      engine: 'none',
      firstSoundMs: -1,
      speed: 0,
      pace: 0,
      heard: undefined,
    });
  });

  test('the first sound is counted from the first line the device sent, and the speed is work over speech', () => {
    const tally = new CallTally();
    tally.asked(1_000);
    tally.asked(1_500);
    tally.piece(500, 2_000, 'native');
    tally.piece(300, 1_000, 'native');
    tally.lineMade();
    tally.sound(2_200, 3_200);
    tally.sound(2_400, 3_200);
    expect(tally.counts()).toMatchObject({
      lines: 1,
      pieces: 2,
      engine: 'native',
      firstSoundMs: 1_200,
      speed: 0.27,
      pace: 1,
    });
  });

  test('the pace is the fastest the reply was asked at', () => {
    const tally = new CallTally();
    tally.piece(100, 1_000, 'native', 2);
    tally.piece(100, 1_000, 'native', 4);
    tally.piece(100, 1_000, 'native', 1.5);
    expect(tally.counts().pace).toBe(4);
  });

  test('what the page heard is the count: the holes inside a line and the pauses between lines, as the page said them', () => {
    const tally = new CallTally();
    tally.played({ gaps: 2, longestGapMs: 550, gapMs: 1_010, pauses: 1, pauseMs: 1_950, unseen: 0 });
    expect(tally.counts().heard).toEqual({ gaps: 2, longestGapMs: 550, gapMs: 1_010, pauses: 1, pauseMs: 1_950 });
  });

  test('a later report replaces an earlier one, because each is a total', () => {
    const tally = new CallTally();
    tally.played({ ...none, gaps: 1, gapMs: 100, longestGapMs: 100 });
    tally.played({ ...none, gaps: 3, gapMs: 400, longestGapMs: 200 });
    expect(tally.counts().heard).toMatchObject({ gaps: 3, gapMs: 400, longestGapMs: 200 });
  });

  test('a page that did not hear the call whole (its output slept) leaves it not known, never 0', () => {
    const tally = new CallTally();
    tally.played({ ...none, unseen: 2 });
    expect(tally.counts().heard).toBeUndefined();
  });

  test('sound that goes down after the last report makes the holes not known again: an old report never passes as the end', () => {
    const tally = new CallTally();
    tally.piece(100, 1_000, 'native');
    tally.played(none); // the person stopped reply 1: no hole
    expect(tally.counts().heard).toBeDefined();
    tally.sound(5_000, 3_200); // reply 2 plays, then the connection dies: nothing new comes
    expect(tally.counts().heard).toBeUndefined();
    const [line] = logOf(tally);
    expect(line?.fields).toMatchObject({ gaps: NOT_KNOWN, pauses: NOT_KNOWN });
  });

  test('sound after a report, then a later report (the stop at the end): the new numbers', () => {
    const tally = new CallTally();
    tally.piece(100, 1_000, 'native');
    tally.played(none);
    tally.sound(5_000, 3_200);
    tally.played({ ...none, gaps: 2, gapMs: 300, longestGapMs: 200 });
    expect(tally.counts().heard).toEqual({ gaps: 2, longestGapMs: 200, gapMs: 300, pauses: 0, pauseMs: 0 });
  });

  test('a clean report of a call that really had no hole is 0, and says so', () => {
    const tally = new CallTally();
    tally.piece(100, 1_000, 'native');
    tally.played(none);
    const [line] = logOf(tally);
    expect(line?.fields).toMatchObject({ gaps: 0, longestGapMs: 0, gapMs: 0, pauses: 0, pauseMs: 0 });
  });

  test('a call the page never reported on says not known in every hole figure', () => {
    const tally = new CallTally();
    tally.piece(100, 1_000, 'wasm');
    const [line] = logOf(tally);
    expect(line?.fields).toMatchObject({
      gaps: NOT_KNOWN,
      longestGapMs: NOT_KNOWN,
      gapMs: NOT_KNOWN,
      pauses: NOT_KNOWN,
      pauseMs: NOT_KNOWN,
    });
  });

  test('the way a call arrived is one fixed word', () => {
    expect(wayOf({ request: { arrival: { kind: 'carried', carrier: 'relay' } } })).toBe('relay');
    expect(wayOf({ request: { arrival: { kind: 'local' } } })).toBe('local');
    expect(wayOf({ request: { arrival: { kind: 'door' } } })).toBe('door');
    expect(wayOf({})).toBe('unknown');
  });

  test('the log line holds numbers and fixed words only, and none for a call with no sound', () => {
    expect(logOf(new CallTally())).toHaveLength(0);
    const tally = new CallTally();
    tally.piece(100, 1_000, 'wasm');
    const lines = logOf(tally);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.message).toBe('voice.stream.counts');
    expect(lines[0]?.fields).toMatchObject({
      stream: 's1',
      engine: 'wasm',
      way: 'relay',
      cpus: 4,
      speed: 0.1,
      pace: 1,
    });
    for (const value of Object.values(lines[0]?.fields ?? {})) expect(['string', 'number']).toContain(typeof value);
  });
});

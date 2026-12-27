import { describe, expect, test } from 'bun:test';
import { CallTally, PHONE_LEAD_MS } from '../../../daemon/lib/stream/call-counts.ts';
import { wayOf } from '../../../daemon/lib/stream/accept.ts';
import { logCallCounts } from '../../../daemon/lib/stream/end-log.ts';

const unit = (id: number, last: boolean, ms = 200) => ({ id, last, samples: (ms / 1000) * 16_000 });

describe('the line of counts at the end of a call', () => {
  test('no sound made: no engine, no first sound, nothing counted', () => {
    const tally = new CallTally();
    expect(tally.counts()).toMatchObject({ pieces: 0, engine: 'none', firstSoundMs: -1, gaps: 0, speed: 0 });
  });

  test('the first sound is counted from the first line the device sent, and the speed is work over speech', () => {
    const tally = new CallTally();
    tally.asked(1_000);
    tally.asked(1_500);
    tally.piece(500, 2_000, 'native');
    tally.piece(300, 1_000, 'native');
    tally.lineMade();
    tally.sound(2_200, undefined, unit(0, false));
    expect(tally.counts()).toMatchObject({ lines: 1, pieces: 2, engine: 'native', firstSoundMs: 1_200, speed: 0.27 });
  });

  test('a unit that goes down after the last one ran out (less the phone\u2019s lead) is a gap INSIDE a line; the sum and the longest are kept', () => {
    const tally = new CallTally();
    tally.sound(0, undefined, unit(0, false)); // runs until 200
    tally.sound(200 - PHONE_LEAD_MS - 10, 200, unit(0, false)); // early enough: no gap (the phone has its lead)
    tally.sound(700, 390, unit(0, false)); // the run ran out at 390: the phone hears 700 + 150 - 390 = 460 ms of nothing
    tally.sound(1_300, 900, unit(0, false)); // 1300 + 150 - 900 = 550
    expect(tally.counts()).toMatchObject({ gaps: 2, gapMs: 1_010, longestGapMs: 550, pauses: 0 });
  });

  test('a unit that opens the next line late is a pause between lines, never a gap in one', () => {
    const tally = new CallTally();
    tally.sound(0, undefined, unit(0, true)); // the last sound of line 0
    tally.sound(2_000, 200, unit(1, false)); // line 1 was not ready: 2000 + 150 - 200 = 1950
    expect(tally.counts()).toMatchObject({ gaps: 0, pauses: 1, pauseMs: 1_950 });
  });

  test('a hush ends the reply: the sound after it opens a new run and leaves no hole', () => {
    const tally = new CallTally();
    tally.sound(0, undefined, unit(0, false));
    tally.hushed();
    tally.sound(5_000, 200, unit(1, false));
    expect(tally.counts()).toMatchObject({ gaps: 0, pauses: 0 });
  });

  test('a hole of 30 ms or less is not one', () => {
    const tally = new CallTally();
    tally.sound(0, undefined, unit(0, false));
    tally.sound(200 + 30 - PHONE_LEAD_MS, 200, unit(0, false)); // exactly 30 ms late
    expect(tally.counts().gaps).toBe(0);
  });

  test('the way a call arrived is one fixed word', () => {
    expect(wayOf({ request: { arrival: { kind: 'carried', carrier: 'relay' } } })).toBe('relay');
    expect(wayOf({ request: { arrival: { kind: 'local' } } })).toBe('local');
    expect(wayOf({ request: { arrival: { kind: 'door' } } })).toBe('door');
    expect(wayOf({})).toBe('unknown');
  });

  test('the log line holds numbers and fixed words only, and none for a call with no sound', () => {
    const lines: { message: string; fields?: Record<string, string | number | boolean> | undefined }[] = [];
    const parts = {
      streamId: 's1',
      log: {
        info: (message: string, fields?: Record<string, string | number | boolean>) => lines.push({ message, fields }),
      },
    };
    logCallCounts(parts, new CallTally().counts(), { way: 'relay', cpus: 4 });
    expect(lines).toHaveLength(0);
    const tally = new CallTally();
    tally.piece(100, 1_000, 'wasm');
    logCallCounts(parts, tally.counts(), { way: 'relay', cpus: 4 });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.message).toBe('voice.stream.counts');
    expect(lines[0]?.fields).toMatchObject({
      stream: 's1',
      engine: 'wasm',
      way: 'relay',
      cpus: 4,
      speed: 0.1,
      gaps: 0,
    });
    for (const value of Object.values(lines[0]?.fields ?? {})) expect(['string', 'number']).toContain(typeof value);
  });
});

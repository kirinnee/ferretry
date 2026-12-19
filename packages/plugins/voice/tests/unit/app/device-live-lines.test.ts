import { describe, expect, test } from 'bun:test';
import type { LineOutcome } from '../../../contract/index.ts';
import { createDeviceLiveLines, deviceLineOptions } from '../../../app/lib/voice-mode/device-live-lines.ts';
import type { SpeakerEvent, SpeakerVoice, SpeakRequest } from '../../../app/lib/voice-chat/ports.ts';
import { createReader } from '../../../contract/index.ts';

/**
 * V1: the phone's own voice says each `<voice>` line the moment it is handed over (it never waits for the turn), one at a time,
 * with the machine voice's queue policy, and tells whoever handed the line over what became of it.
 */

function fake(options: { supported?: boolean; failSync?: boolean; throwSpeak?: boolean; throwStop?: boolean } = {}) {
  const spoken: string[] = [];
  const requests: SpeakRequest[] = [];
  let stops = 0;
  let listener: ((event: SpeakerEvent) => void) | null = null;
  const active: boolean[] = [];
  const outcomes = new Map<string, LineOutcome>();
  const lines = createDeviceLiveLines({
    speaker: {
      supported: options.supported ?? true,
      speak: (request, onEvent) => {
        if (options.throwSpeak === true) throw new Error('the browser refused');
        spoken.push(request.segments.join(' '));
        requests.push(request);
        listener = onEvent;
        if (options.failSync === true) onEvent({ type: 'error', reason: 'failed' });
      },
      stop: () => {
        if (options.throwStop === true) throw new Error('already quiet');
        stops += 1;
        listener = null;
      },
    },
    options: () => ({ rate: 1.2, language: 'en-US' }),
    onActive: now => void active.push(now),
  });
  const say = (id: string, text: string, kind: 'first' | 'line' = 'line'): boolean =>
    lines.say({ id, text, kind }, outcome => void outcomes.set(id, outcome));
  return {
    lines,
    say,
    spoken,
    requests,
    active,
    outcomes,
    stops: () => stops,
    /** The device voice finishes the line it is saying. */
    finish: () => listener?.({ type: 'end' }),
    /** Something else took the voice (the browser cancelled the utterance). */
    cancel: () => listener?.({ type: 'stopped' }),
    fail: () => listener?.({ type: 'error', reason: 'failed' }),
  };
}

describe('the phone voice says a line the moment it is handed over', () => {
  test('speaks at once, with the request options, and reports played when it ends', () => {
    const f = fake();
    expect(f.say('r#0', 'On it.', 'first')).toBe(true);
    expect(f.spoken).toEqual(['On it.']);
    expect(f.requests[0]?.rate).toBe(1.2);
    expect(f.active).toEqual([true]);
    expect(f.outcomes.size).toBe(0);
    f.finish();
    expect(f.outcomes.get('r#0')).toBe('played');
    expect(f.active).toEqual([true, false]);
  });

  test('a second line waits behind the first, then follows it', () => {
    const f = fake();
    f.say('a#0', 'One.', 'first');
    f.say('b#0', 'Two.');
    expect(f.spoken).toEqual(['One.']);
    f.finish();
    expect(f.spoken).toEqual(['One.', 'Two.']);
    f.finish();
    expect(f.outcomes.get('b#0')).toBe('played');
    expect(f.active).toEqual([true, false]);
  });

  test('a device with no voice refuses the line at the door', () => {
    const f = fake({ supported: false });
    expect(f.say('a#0', 'One.')).toBe(false);
    expect(f.spoken).toEqual([]);
    expect(f.active).toEqual([]);
  });

  test('a voice that cannot say it reports failed, and the next line is still tried', () => {
    const f = fake();
    f.say('a#0', 'One.', 'first');
    f.say('b#0', 'Two.');
    f.fail();
    expect(f.outcomes.get('a#0')).toBe('failed');
    expect(f.spoken).toEqual(['One.', 'Two.']);
  });

  test('a voice that fails on the spot does not strand the queue', () => {
    const f = fake({ failSync: true });
    f.say('a#0', 'One.', 'first');
    expect(f.outcomes.get('a#0')).toBe('failed');
    expect(f.active.at(-1)).toBe(false);
  });

  test('a voice that throws on speak fails that line and goes on to the next', () => {
    const f = fake({ throwSpeak: true });
    f.say('a#0', 'One.', 'first');
    f.say('b#0', 'Two.');
    expect(f.outcomes.get('a#0')).toBe('failed');
    expect(f.outcomes.get('b#0')).toBe('failed');
    expect(f.active.at(-1)).toBe(false);
  });

  test('a voice that throws on stop still tells every line what became of it', () => {
    const f = fake({ throwStop: true });
    f.say('a#0', 'One.', 'first');
    f.lines.quiet();
    expect(f.outcomes.get('a#0')).toBe('hushed');
    expect(f.active).toEqual([true, false]);
  });
});

describe('the queue policy', () => {
  test('a waiting progress line is dropped when a newer line arrives; the first line and the line being said are not', () => {
    const f = fake();
    f.say('a#0', 'Looking.', 'first');
    f.say('b#0', 'Still looking.');
    f.lines.outdate(['a#0', 'b#0']);
    // The first line is never dropped, and it is being said.
    expect(f.outcomes.size).toBe(0);
    f.say('c#0', 'Found it.');
    expect(f.outcomes.get('b#0')).toBe('dropped');
    expect(f.outcomes.has('a#0')).toBe(false);
    f.finish();
    expect(f.spoken).toEqual(['Looking.', 'Found it.']);
    f.finish();
    expect(f.outcomes.get('c#0')).toBe('played');
  });

  test('an outdated line still waiting is dropped the moment the reader says so, if a newer one is behind it', () => {
    const f = fake();
    f.say('a#0', 'One.', 'first');
    f.say('b#0', 'Two.');
    f.say('c#0', 'Three.');
    f.lines.outdate(['b#0']);
    expect(f.outcomes.get('b#0')).toBe('dropped');
    f.finish();
    expect(f.spoken).toEqual(['One.', 'Three.']);
  });

  test('the newest line is never dropped, and a line nobody called progress is kept', () => {
    const f = fake();
    f.say('a#0', 'One.', 'first');
    f.say('b#0', 'Two.');
    f.say('c#0', 'Three.');
    f.lines.outdate(['c#0']);
    expect(f.outcomes.size).toBe(0);
  });
});

describe('stopping', () => {
  test('quiet hushes the voice and tells every line it was hushed (said, never read again)', () => {
    const f = fake();
    f.say('a#0', 'One.', 'first');
    f.say('b#0', 'Two.');
    f.lines.quiet();
    expect(f.stops()).toBe(1);
    expect(f.outcomes.get('a#0')).toBe('hushed');
    expect(f.outcomes.get('b#0')).toBe('hushed');
    expect(f.active).toEqual([true, false]);
    // The voice's own answer to our stop is not taken for someone else's.
    f.finish();
    expect(f.spoken).toEqual(['One.']);
  });

  test('quiet with nothing queued does nothing', () => {
    const f = fake();
    f.lines.quiet();
    expect(f.stops()).toBe(0);
  });

  test('a line talked over (hush) is dropped for good: never finished, never read again', () => {
    const f = fake();
    f.say('a#0', 'One.', 'first');
    f.lines.hush();
    expect(f.outcomes.get('a#0')).toBe('dropped');
  });

  test('something else taking the voice leaves this line and what waits behind it unplayed', () => {
    const f = fake();
    f.say('a#0', 'One.', 'first');
    f.say('b#0', 'Two.');
    f.cancel();
    expect(f.outcomes.get('a#0')).toBe('unplayed');
    expect(f.outcomes.get('b#0')).toBe('unplayed');
    expect(f.active).toEqual([true, false]);
  });

  test('dispose tells what was not played and leaves nothing speaking', () => {
    const f = fake();
    f.say('a#0', 'One.', 'first');
    f.lines.dispose();
    expect(f.stops()).toBe(1);
    expect(f.outcomes.get('a#0')).toBe('unplayed');
  });
});

describe('with the reader of the rows: the end-of-turn reading says only what was not played', () => {
  const closed = (text: string): readonly string[] =>
    [...text.matchAll(/<v>(.*?)<\/v>/gu)].map(match => match[1] ?? '');
  const reply = {
    markdown: '<v>Looking.</v><v>Found it.</v>',
    rows: [{ id: 'r1', text: '<v>Looking.</v><v>Found it.</v>' }],
  };

  test('lines played live are not read again, and neither is a line talked over', () => {
    const reader = createReader(closed);
    const f = fake();
    const hand = (id: string, text: string, kind: 'first' | 'line'): void => {
      const settled = reader.accepted(id);
      f.lines.say({ id, text, kind }, settled);
    };
    hand('r1#0', 'Looking.', 'first');
    f.finish();
    hand('r1#1', 'Found it.', 'line');
    expect(reader.unsaid(reply)).toBe('');
    f.lines.hush();
    expect(reader.unsaid(reply)).toBe('');
  });
});

describe('what a line is said with', () => {
  const voice = (id: string, lang: string, local: boolean): SpeakerVoice => ({
    id,
    name: id,
    lang,
    local,
    isDefault: false,
  });

  test('the picked voice, the clamped rate and the language', () => {
    const speaker = { voices: () => [voice('a', 'en-US', true), voice('b', 'en-US', true)] };
    expect(deviceLineOptions(speaker, { voiceId: 'b', rate: 9 }, 'en-US')).toMatchObject({
      voice: { id: 'b' },
      rate: 2,
      language: 'en-US',
    });
  });

  test('a voice list that throws leaves the speaker to pick (no voice named)', () => {
    const speaker = {
      voices: (): readonly SpeakerVoice[] => {
        throw new Error('not yet');
      },
    };
    expect(deviceLineOptions(speaker, { voiceId: null, rate: 1 }, 'en-US').voice).toBeNull();
  });
});

describe('the person talks over the phone’s own voice (round 9)', () => {
  test('what was waiting is dropped for good, and the next reply’s lines start clean on the voice, never the old line', () => {
    const f = fake();
    f.say('a#0', 'The old line, half said.', 'first');
    f.say('a#1', 'The old line, still waiting.');
    f.lines.hush();
    expect(f.outcomes.get('a#0')).toBe('dropped');
    expect(f.outcomes.get('a#1')).toBe('dropped');
    // The voice's own "stopped" for the cancelled line arrives late: it must not touch the next reply.
    f.cancel();
    f.say('b#0', 'The new reply.', 'first');
    f.finish();
    expect(f.spoken).toEqual(['The old line, half said.', 'The new reply.']);
    expect(f.outcomes.get('b#0')).toBe('played');
  });

  test('any cut stops the line in progress in that same call (speechSynthesis.cancel), with no frame of it said after (round 10)', () => {
    const f = fake();
    f.say('a#0', 'The old line, half said.', 'first');
    expect(f.stops()).toBe(0);
    f.lines.hush();
    // The speaker was told to stop before hush returned: nothing waits on a timer, so the stop is inside 150 ms by construction.
    expect(f.stops()).toBe(1);
    f.finish();
    expect(f.spoken).toEqual(['The old line, half said.']);
    // Muting the reply voice and a new message stop it the same way.
    f.say('b#0', 'Another.', 'first');
    f.lines.quiet();
    expect(f.stops()).toBe(2);
  });

  test('a line that was talked over is never read at the end of the turn, and the rest of that turn is not said', () => {
    const closed = (text: string): readonly string[] =>
      [...text.matchAll(/<v>(.*?)<\/v>/gu)].map(match => match[1] ?? '');
    const reader = createReader(closed);
    const f = fake();
    const live = { live: true, visible: true } as const;
    const person = (id: string) => ({ id, kind: 'user', text: 'go' });
    reader.observe([person('u0')], live);
    const rows = [person('u1'), { id: 'r1', kind: 'assistant', text: '<v>Looking.</v>' }];
    for (const line of reader.observe(rows, live).lines)
      f.lines.say({ id: line.id, text: line.text, kind: line.kind }, reader.accepted(line.id));
    f.lines.hush();
    reader.cut();
    // The ferret writes on: a later line of the interrupted turn is not handed to the voice.
    const grown = [person('u1'), { id: 'r1', kind: 'assistant', text: '<v>Looking.</v><v>Found it.</v>' }];
    expect(reader.observe(grown, live).lines).toEqual([]);
    expect(
      reader.unsaid({
        markdown: '<v>Looking.</v><v>Found it.</v>',
        rows: [{ id: 'r1', text: '<v>Looking.</v><v>Found it.</v>' }],
      }),
    ).toBe('');
    // The next turn starts clean.
    const next = [...grown, person('u2'), { id: 'r2', kind: 'assistant', text: '<v>Fresh.</v>' }];
    expect(reader.observe(next, live).lines).toEqual([{ id: 'r2#0', text: 'Fresh.', kind: 'first' }]);
  });
});

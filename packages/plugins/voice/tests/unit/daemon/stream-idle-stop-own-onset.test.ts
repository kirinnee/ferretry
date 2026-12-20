import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame } from '../../../contract/index.ts';
import { chat, rig, spoken } from '../../support/daemon/speaker-rig.ts';

/**
 * A HELD IDLE "STOP, ER." KEEPS ITS OWN ONSET. The bare-stop check ("is this the reply's own `stop` coming back?") reads where
 * the turn began. A stop held as unfinished goes out later, after other turns; it must be judged where ITS turn began (no reply was
 * playing), never where the next, dropped turn began (inside a reply that says "stop"). Final end-to-end review, P0-A.
 */

const STOP_AND_WAIT = '[interrupted: the person stopped you and said nothing else.';

describe('a held idle "Stop, er." with a reply that says "stop" playing over the next turn', () => {
  test('still goes as stop and wait: the held turn is judged at its own onset', async () => {
    const said = { text: 'Stop, er.' };
    const r = await rig({ reply: spoken().reply, words: () => said.text });
    r.start({ ...chat, reply: 'machine', speaker: 'off', style: 'quick' });
    await r.talk(1_500);
    await r.talk(2_500, true);
    await r.talk(800);
    expect(r.sent).toEqual([]); // held: "Stop, er." sounds unfinished
    // The ferret answers with a line that says "stop", and the next turn (no words) begins over it and is dropped.
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: 'I will stop the build now. '.repeat(8) }));
    await r.talk(400);
    said.text = '.';
    await r.talk(600, true);
    await r.talk(1_000);
    expect(r.sent).toEqual([]);
    await r.talk(1_500);
    await r.talk(8_000);
    await r.talk(8_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    expect(r.sent[0]).not.toContain('(voice');
  });
});

import { describe, expect, test } from 'bun:test';
import {
  formatCutOnlyTurn,
  formatSpokenTurn,
  isCutOnlyTurn,
  quietVoiceText,
  readVoiceMessage,
  VOICE_ENTRY_PREFIX,
  voiceMarkerLabel,
} from '../../contract/index.ts';

/** The voice markers (`contract/voice-markers.ts`): the typed parts of a spoken turn, and what every surface shows for them. */

/** The cut note Voice writes (its own test pins that `noteText` writes exactly this shape). */
const CUT = (heard: string): string => `[cut after: ${heard}]`;

describe('a spoken turn', () => {
  test('is the marker and the words, and the agent-bound text keeps both exactly', () => {
    const text = formatSpokenTurn('check the logs');
    expect(text).toBe('(voice) check the logs');
    expect(readVoiceMessage(text)).toEqual({ markers: [{ kind: 'spoken' }], words: 'check the logs' });
  });

  test('carries where the person cut in, as one more typed part in front of the words', () => {
    const note = CUT('"I found two files"');
    const text = formatSpokenTurn('stop, use the other one', note);
    expect(text).toBe(`${note} (voice) stop, use the other one`);
    expect(readVoiceMessage(text)).toEqual({
      markers: [{ kind: 'cut', heard: 'I found two files' }, { kind: 'spoken' }],
      words: 'stop, use the other one',
    });
  });

  test('reads a cut where nothing was heard, and a long heard end that starts with an ellipsis', () => {
    const none = readVoiceMessage(`${CUT('nothing')} (voice) no`);
    expect(none?.markers[0]).toEqual({ kind: 'cut', heard: null });
    const long = readVoiceMessage(`${CUT('"…w14 w15 w16 w17 w18 w19"')} (voice) no`);
    expect(long?.markers[0]).toEqual({ kind: 'cut', heard: 'w14 w15 w16 w17 w18 w19' });
  });

  test('keeps the old, longer note as plain text: it is no marker any more', () => {
    expect(readVoiceMessage('[heard up to: "a"; not heard: "b"] (voice) hi')).toBeNull();
  });
});

describe('the ON marker', () => {
  test('rides the first spoken turn, between the cut note and (voice)', () => {
    const text = formatSpokenTurn('check the build', undefined, true);
    expect(text).toBe('(voice mode on) (voice) check the build');
    expect(readVoiceMessage('(voice mode on) (voice) hello')).toEqual({
      markers: [{ kind: 'entry' }, { kind: 'spoken' }],
      words: 'hello',
    });
  });

  test('comes after a cut note', () => {
    const note = CUT('"two files"');
    const text = formatSpokenTurn('use the other one', note, true);
    expect(text).toBe(`${note} ${VOICE_ENTRY_PREFIX} (voice) use the other one`);
    expect(readVoiceMessage(text)).toEqual({
      markers: [{ kind: 'cut', heard: 'two files' }, { kind: 'entry' }, { kind: 'spoken' }],
      words: 'use the other one',
    });
  });

  test('is one chip label with the person’s words kept: a list, preview or search shows the words', () => {
    expect(voiceMarkerLabel({ kind: 'entry' })).toBe('Voice mode on');
    expect(quietVoiceText('(voice mode on) (voice) check the build')).toBe('check the build');
  });

  test('a bare (voice mode on) followed by anything else reads as an entry with no words, shown as its label', () => {
    expect(readVoiceMessage('(voice mode on) hello')).toEqual({ markers: [{ kind: 'entry' }], words: '' });
    expect(quietVoiceText('(voice mode on) hello')).toBe('Voice mode on');
  });

  test('is never read from behind a cut note unless a spoken turn follows', () => {
    expect(readVoiceMessage(`${CUT('nothing')} ${VOICE_ENTRY_PREFIX} hello`)).toBeNull();
  });
});

describe('voice mode off', () => {
  test('is implicit: a (voice mode off) message is plain text, never a marker', () => {
    const text = '(voice mode off) back to normal';
    expect(readVoiceMessage(text)).toBeNull();
    expect(quietVoiceText(text)).toBe(text);
  });
});

describe('a cut with nothing said after it', () => {
  test('tells the ferret to stop and wait, and still reads as one cut chip with no words', () => {
    const text = formatCutOnlyTurn(CUT('"I found two files"'));
    expect(text).toContain('do not continue or repeat your reply');
    expect(text).toContain('wait for them to speak');
    expect(readVoiceMessage(text)).toEqual({ markers: [{ kind: 'cut', heard: 'I found two files' }], words: '' });
    expect(quietVoiceText(text)).toBe('');
  });

  test('is known as a cut-only turn; a plain cut note, a cut with words and plain text are not', () => {
    expect(isCutOnlyTurn(formatCutOnlyTurn(CUT('"I found two files"')))).toBe(true);
    expect(isCutOnlyTurn(formatCutOnlyTurn(CUT('nothing')))).toBe(true);
    expect(isCutOnlyTurn(CUT('"I found two files"'))).toBe(false);
    expect(isCutOnlyTurn(formatSpokenTurn('tell me about it', CUT('"I found"')))).toBe(false);
    expect(isCutOnlyTurn('hello')).toBe(false);
  });

  test('reads a cut where nothing was heard the same way', () => {
    expect(readVoiceMessage(formatCutOnlyTurn(CUT('nothing')))).toEqual({
      markers: [{ kind: 'cut', heard: null }],
      words: '',
    });
  });
});

describe('a message with no voice marker', () => {
  test.each(['hello', '(voice mail is full)', 'I said (voice) once', '[cut after: me] hello', ''])(
    'is the person’s own text, untouched: %p',
    text => {
      expect(readVoiceMessage(text)).toBeNull();
      expect(quietVoiceText(text)).toBe(text);
    },
  );
});

describe('what a list, preview or search shows', () => {
  test('is the words alone for a spoken turn, with or without a cut', () => {
    expect(quietVoiceText('(voice) check the logs')).toBe('check the logs');
    expect(quietVoiceText(formatSpokenTurn('use the other', CUT('"a"')))).toBe('use the other');
  });

  test('is one chip label for a bare entry marker, never raw text', () => {
    expect(quietVoiceText('(voice mode on) hello')).toBe('Voice mode on');
  });

  test('never prints the raw markers', () => {
    for (const text of ['(voice mode on) (voice) hi', '(voice) hi', formatSpokenTurn('hi', CUT('"a"'))]) {
      expect(quietVoiceText(text)).not.toContain('(voice');
      expect(quietVoiceText(text)).not.toContain('[cut after');
    }
  });
});

describe('the chip labels', () => {
  test('say what happened in a few words', () => {
    expect(voiceMarkerLabel({ kind: 'entry' })).toBe('Voice mode on');
    expect(voiceMarkerLabel({ kind: 'spoken' })).toBe('Spoken');
    expect(voiceMarkerLabel({ kind: 'cut', heard: 'two files' })).toBe("You cut in after: 'two files'");
    expect(voiceMarkerLabel({ kind: 'cut', heard: null })).toBe('You cut in before it was heard');
  });

  test('cut a long heard end short', () => {
    const label = voiceMarkerLabel({ kind: 'cut', heard: 'word '.repeat(40).trim() });
    expect(label.length).toBeLessThan(90);
    expect(label.endsWith("…'")).toBe(true);
  });
});

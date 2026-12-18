import { describe, expect, it } from 'bun:test';
import { readLiveFrame } from '../../../../app/chat/live-ferret-stream.ts';

/** What one text frame off the chat's live stream means: a reset is a "re-read", never a replay of anything. */
describe('the chat reads a reset frame as a nudge to re-read', () => {
  const frame = (value: unknown): string => JSON.stringify(value);

  it('takes a reset for the ferret on screen', () => {
    expect(readLiveFrame(frame({ kind: 'reset', reset: { sessionId: 'F1', after: 900 } }), 'F1')).toEqual({
      kind: 'reset',
    });
  });

  it('ignores a reset for another ferret, or one with no session', () => {
    expect(readLiveFrame(frame({ kind: 'reset', reset: { sessionId: 'F2', after: 9 } }), 'F1')).toEqual({
      kind: 'ignored',
    });
    expect(readLiveFrame(frame({ kind: 'reset' }), 'F1')).toEqual({ kind: 'ignored' });
  });

  it('still reads the frames it always read, and ignores bytes, junk and idle proofs', () => {
    expect(readLiveFrame(frame({ kind: 'transcript', transcript: { sessionId: 'F1', at: 'x' } }), 'F1')).toEqual({
      kind: 'transcript',
    });
    expect(readLiveFrame(new Uint8Array(), 'F1')).toEqual({ kind: 'ignored' });
    expect(readLiveFrame('not json', 'F1')).toEqual({ kind: 'ignored' });
    expect(readLiveFrame('null', 'F1')).toEqual({ kind: 'ignored' });
    expect(readLiveFrame(frame({ kind: 'idle' }), 'F1')).toEqual({ kind: 'ignored' });
  });
});

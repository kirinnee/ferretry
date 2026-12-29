import { describe, expect, it } from 'bun:test';
import {
  observedModelStatePatch,
  projectObservedModel,
  projectSetEffort,
} from '../../../../../daemon/lib/session/observer/observed-runtime.ts';
import type { TranscriptEvent } from '../../../../../daemon/lib/session/peers/transcript.ts';

const settings = (words: { setEffort?: string; model?: string }, timestamp?: string): TranscriptEvent => ({
  kind: 'settings',
  harness: 'claude',
  role: 'system',
  ...(timestamp === undefined ? {} : { timestamp }),
  settings: words,
});
const FIRST = '2027-01-15T08:00:00.000Z';
const LATER = '2027-01-15T08:01:00.000Z';

describe('a level set in the pane, in a tail', () => {
  it('is the newest one, with its instant, whatever other settings follow it', () => {
    const tail = [
      settings({ setEffort: 'max' }, FIRST),
      settings({ setEffort: 'low' }, LATER),
      settings({ model: 'opus' }, LATER),
    ];
    expect(projectSetEffort(tail)).toEqual({ level: 'low', at: LATER });
  });

  it('is nothing in a tail that names none, and one with no instant proves nothing', () => {
    expect(projectSetEffort([settings({ model: 'opus' }, FIRST)])).toBeUndefined();
    expect(projectSetEffort([settings({ setEffort: 'max' })])).toBeUndefined();
  });

  it('is no word on what the ferret runs now, so the state document gets none', () => {
    expect(observedModelStatePatch({}, projectObservedModel([settings({ setEffort: 'max' }, FIRST)]))).toEqual({});
  });
});

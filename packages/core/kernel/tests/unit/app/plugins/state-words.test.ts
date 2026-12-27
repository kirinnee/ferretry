import { describe, expect, it } from 'bun:test';
import { stateWord } from '../../../../app/plugins/lib/state-words.ts';

describe('the state word under a plugin on Settings › Plugins', () => {
  const base = { on: true, target: true, way: undefined, facts: undefined } as const;

  it('says nothing for a plugin that is on and runs', () => {
    expect(stateWord(base)).toBeUndefined();
    expect(stateWord({ ...base, facts: { state: 'running' } })).toBeUndefined();
  });

  it('says Off for one that is off and nothing is on its way', () => {
    expect(stateWord({ ...base, on: false, target: false })).toBe('Off');
  });

  it('says Restart to apply, with the way, for one that is on its way', () => {
    expect(stateWord({ ...base, on: false, target: true, way: 'Off now. Turns on after the restart.' })).toBe(
      'Restart to apply. Off now. Turns on after the restart.',
    );
  });

  it("says Stopped with the machine's reason for one that is on and does not run, and Parked the same way", () => {
    expect(stateWord({ ...base, facts: { state: 'stopped', reason: 'it crashed' } })).toBe('Stopped: it crashed');
    expect(stateWord({ ...base, facts: { state: 'parked', reason: 'crashed 3 times' } })).toBe(
      'Stopped: crashed 3 times',
    );
    expect(stateWord({ ...base, facts: { state: 'stopped' } })).toBe('Stopped');
  });

  it('never says Stopped for one that is off: Off is the word', () => {
    expect(stateWord({ ...base, on: false, target: false, facts: { state: 'stopped', reason: 'off' } })).toBe('Off');
  });

  it('says Screen not shown for one the machine runs whose screen this app cannot show', () => {
    expect(stateWord({ ...base, facts: { state: 'running', screenProblem: 'Update the app.' } })).toBe(
      'Screen not shown: Update the app.',
    );
  });
});

import { describe, expect, it } from 'bun:test';
import { INSTALL_STEPS, shownItems, stepStates } from '../../../app/features/agents/install-progress.tsx';

describe('the steps of an install, as the daemon reports them', () => {
  it('has the three steps in order, and marks the one being worked on, those left behind and those not reached', () => {
    expect(INSTALL_STEPS.map(step => step.stage)).toEqual(['waiting', 'installing', 'checking']);
    expect(stepStates('waiting')).toEqual(['now', 'next', 'next']);
    expect(stepStates('installing')).toEqual(['done', 'now', 'next']);
    expect(stepStates('checking')).toEqual(['done', 'done', 'now']);
  });

  it('shows every step done for a finished tool, and none moving for a failed one (its sentence says what happened)', () => {
    expect(stepStates('done')).toEqual(['done', 'done', 'done']);
    expect(stepStates('failed')).toEqual(['next', 'next', 'next']);
  });

  it('draws nothing before any install has been read, and a finished tool only while an install runs', () => {
    expect(shownItems(null, false)).toEqual([]);
    const progress = {
      running: false,
      items: [
        { harness: 'a', how: 'x.', stage: 'done' as const },
        { harness: 'b', how: 'y.', stage: 'failed' as const, sentence: 'No.' },
      ],
    };
    expect(shownItems(progress, false).map(item => item.harness)).toEqual(['b']);
    expect(shownItems(progress, true).map(item => item.harness)).toEqual(['a', 'b']);
  });
});

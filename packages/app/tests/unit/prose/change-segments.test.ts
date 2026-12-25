/** HOW A CHANGE IS GROUPED for the eye: shared runs collapse into one count, each run that moved is ONE group, old beside new. */

import { describe, expect, it } from 'bun:test';
import { type ChangeBlock, changeSegments } from '../../../src/prose/change-segments.ts';

const same = (text: string): ChangeBlock => ({ kind: 'same', text });
const removed = (text: string): ChangeBlock => ({ kind: 'removed', text });
const added = (text: string): ChangeBlock => ({ kind: 'added', text });

describe('the groups of a change', () => {
  it('has none for nothing', () => {
    expect(changeSegments([])).toEqual([]);
  });

  it('counts a run of blocks both versions share as one line', () => {
    expect(changeSegments([same('a'), same('b'), same('c')])).toEqual([{ kind: 'same', blocks: 3 }]);
  });

  it('sets a rewritten paragraph beside the paragraph it replaced, with the shared blocks around it', () => {
    expect(changeSegments([same('a'), removed('old'), added('new'), same('b'), same('c')])).toEqual([
      { kind: 'same', blocks: 1 },
      { kind: 'moved', removed: ['old'], added: ['new'] },
      { kind: 'same', blocks: 2 },
    ]);
  });

  it('keeps a run of removals and additions in ONE group, in the order it was read', () => {
    expect(changeSegments([removed('x1'), removed('x2'), added('y1'), removed('x3'), added('y2')])).toEqual([
      { kind: 'moved', removed: ['x1', 'x2', 'x3'], added: ['y1', 'y2'] },
    ]);
  });

  it('shows a block that is only added, or only removed, with nothing on the other side', () => {
    expect(changeSegments([added('new'), same('a'), removed('gone')])).toEqual([
      { kind: 'moved', removed: [], added: ['new'] },
      { kind: 'same', blocks: 1 },
      { kind: 'moved', removed: ['gone'], added: [] },
    ]);
  });
});

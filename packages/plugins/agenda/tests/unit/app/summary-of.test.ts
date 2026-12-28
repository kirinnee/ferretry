import { describe, expect, it } from 'bun:test';
import { summaryOf } from '../../../app/lib/ask-view.ts';
import { homeNeedLines } from '../../../app/lib/home-needs.ts';
import { row } from '../../support/app/ask-world.ts';

describe('summaryOf (the small line of a row)', () => {
  it('draws nothing when the words only repeat the title, ignoring case and spacing', () => {
    expect(summaryOf({ title: 'Nothing to do here', summary: '  nothing  to do HERE ' })).toBeUndefined();
    expect(summaryOf({ title: 'Nothing to do here', summary: 'Nothing to do here' })).toBeUndefined();
  });
  it('draws the words when they say something else', () => {
    expect(summaryOf({ title: 'Disk is filling', summary: 'Only 2 GB left.' })).toBe('Only 2 GB left.');
    expect(summaryOf({ title: 'Disk is filling' })).toBeUndefined();
  });
  it('a title that is a cut of a longer sentence is not a repeat (the opened page treats it the same way)', () => {
    expect(summaryOf({ title: 'Nothing to do', summary: 'Nothing to do here, the rollout finished.' })).toBe(
      'Nothing to do here, the rollout finished.',
    );
  });
});

describe("the first page's machine line uses the same rule", () => {
  const own = (n: number, over = {}) => row(n, { from: undefined, ...over });
  it('a notice whose words repeat its title has no small line at all', () => {
    const lines = homeNeedLines(
      [own(1, { type: 'notice', title: 'Nothing to do', summary: 'nothing to do' })],
      () => undefined,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]?.why).toBeUndefined();
  });
  it('a topic is no line, a ferret’s or the machine’s own', () => {
    expect(homeNeedLines([own(4, { type: 'topic' }), row(5, { type: 'topic' })], () => undefined)).toEqual([]);
  });
  it('a notice with other words has two lines', () => {
    const lines = homeNeedLines(
      [own(2, { type: 'notice', title: 'Disk', summary: 'Only 2 GB left.' })],
      () => undefined,
    );
    expect(lines[0]?.why).toBe('Only 2 GB left.');
  });
  it('a question keeps its filler when it has no words of its own', () => {
    const lines = homeNeedLines([own(3, { type: 'choice', title: 'Pick a disk' })], () => undefined);
    expect(lines[0]?.why).toBe('This computer is waiting for you.');
  });
});

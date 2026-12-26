import { describe, expect, it } from 'bun:test';
import { afterLine } from '../../../app/lib/after-line.ts';

describe('what follows an answer', () => {
  it.each([
    'I install it.',
    'Nothing breaks: I start the walk.',
    'Nothing more is needed from you today, I send the list.',
    'No more waiting: it starts.',
    'Nothing is asked of you until Friday, then I ask again.',
  ])('is said as one line: %s', after => {
    expect(afterLine(after)).toBe(`Then: ${after}`);
  });
  it.each([
    undefined,
    '',
    '  ',
    'Nothing more.',
    'nothing more',
    'Nothing.',
    'Nothing else!',
    'Nothing happens.',
    'Nothing changes',
    'There is nothing to do.',
    'Nothing more is needed.',
    'Nothing more after this.',
    'None',
    'N/A',
    'No more.',
    'No further action.',
    // What `fy agenda done --result` writes for a finished item.
    'Nothing is asked of you: it is finished.',
    'not-needed',
    '-',
    '—',
  ])('is left out where nothing does: %p', after => {
    expect(afterLine(after)).toBeUndefined();
  });
});

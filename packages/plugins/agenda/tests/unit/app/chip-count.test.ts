import { describe, expect, it } from 'bun:test';
import { chipCount } from '../../../app/lib/chip-count.ts';
import { groupAsks } from '../../../app/lib/group-asks.ts';
import { row } from '../../support/app/ask-world.ts';

const said = (rows: Parameters<typeof groupAsks>[0], cut = false) => {
  const { parts, tone } = chipCount(groupAsks(rows), cut);
  return { words: parts.map(part => part.text), tone };
};

describe('what the chip says', () => {
  it('says each group once, what needs the owner first', () => {
    expect(
      said([row(1), row(2, { waiting: 'ferret' }), row(3, { waiting: 'snoozed' }), row(4, { type: 'notice' })]),
    ).toEqual({
      words: ['1 needs you', '1 with the ferret', '1 later', '1 to read'],
      tone: 'needs',
    });
    expect(said([])).toEqual({ words: [], tone: 'quiet' });
  });

  it('counts a new answer apart from what needs the owner', () => {
    const answer = { type: 'agenda', waiting: 'ferret', gotIt: 'first' } as const;
    expect(said([row(1, answer)])).toEqual({ words: ['1 new answer'], tone: 'quiet' });
    expect(said([row(1, answer), row(2, answer), row(3)]).words).toEqual(['1 needs you', '2 new answers']);
  });

  it('draws only what needs the owner and new answers, and one resting group when there is nothing else', () => {
    const drawn = (...rows: Parameters<typeof groupAsks>[0]) =>
      chipCount(groupAsks(rows), false).shown.map(part => part.text);
    const resting = [row(1, { waiting: 'ferret' }), row(2, { waiting: 'snoozed' }), row(3, { type: 'notice' })];
    expect(drawn(...resting, row(4), row(5, { type: 'agenda', waiting: 'ferret', gotIt: 'first' }))).toEqual([
      '1 needs you',
      '1 new answer',
    ]);
    expect(drawn(...resting)).toEqual(['1 with the ferret']);
    expect(drawn()).toEqual([]);
  });

  it('is urgent only for an item on the owner’s turn', () => {
    expect(said([row(1, { urgency: 3 }), row(2)])).toEqual({ words: ['2 need you, 1 urgent'], tone: 'urgent' });
    expect(said([row(1, { urgency: 3, waiting: 'ferret' })])).toEqual({ words: ['1 with the ferret'], tone: 'quiet' });
  });

  it('never says an exact number while more pages wait', () => {
    expect(said([row(1, { urgency: 3 })], true).words).toEqual(['1+ need you, 1+ urgent']);
  });
});

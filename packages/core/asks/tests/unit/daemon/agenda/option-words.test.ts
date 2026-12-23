import { describe, it } from 'bun:test';
import should from 'should';
import { describedOptions } from '../../../../daemon/lib/agenda/option-words.ts';

describe('option words on a raised item', () => {
  it('should hand an option its words from optionDetails, matching the label without case or edge spaces', () => {
    const actual = describedOptions(
      [{ label: 'Ship it' }, { label: ' Wait ' }, { label: 'Drop' }],
      [
        { label: 'ship it', detail: 'Release today.' },
        { label: 'Wait', detail: 'Hold\n  one more day.' },
      ],
    );

    should(actual).deepEqual([
      { label: 'Ship it', description: 'Release today.' },
      { label: ' Wait ', description: 'Hold one more day.' },
      { label: 'Drop' },
    ]);
  });

  it('should keep an option that already has its own description', () => {
    const actual = describedOptions([{ label: 'A', description: 'Own words.' }], [{ label: 'A', detail: 'Other.' }]);

    should(actual).deepEqual([{ label: 'A', description: 'Own words.' }]);
  });

  it('should cut long words to one line of at most 240 characters', () => {
    const [first] = describedOptions([{ label: 'A' }], [{ label: 'A', detail: 'x '.repeat(400) }]);

    should(first?.description?.length).be.belowOrEqual(240);
    should(first?.description).not.match(/\n/u);
  });

  it('should leave the options alone when nothing is explained', () => {
    should(describedOptions([{ label: 'A' }], undefined)).deepEqual([{ label: 'A' }]);
  });
});

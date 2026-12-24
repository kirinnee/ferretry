import { describe, it } from 'bun:test';
import should from 'should';
import { fitDetail } from '../../daemon/lib/stuck-rows.ts';
import { MAX_AGENDA_DETAIL_LENGTH } from '../../daemon/lib/protocol.ts';

describe('the details of a list of stuck ferrets', () => {
  const head = ['Ferretry checked each one.', 'Nothing is resent.'];

  it('should hold everything when it fits, with no count line', () => {
    const text = fitDetail(head, ['- a', '- b'], 2);
    should(text).equal([...head, '- a', '- b'].join('\n'));
  });

  it('should say how many are left out when the caller listed only some', () => {
    const text = fitDetail(head, ['- a', '- b'], 7);
    should(text.split('\n').at(-1)).equal('…and 5 more.');
  });

  it('should say how many rows were left out for length, and never cut that line', () => {
    const rows = Array.from({ length: 12 }, (_, at) => `- ferret ${at}: ${'x'.repeat(400)}`);
    const text = fitDetail(head, rows, 12);
    const lines = text.split('\n');
    const shown = lines.filter(line => line.startsWith('- ')).length;
    should(text.length).be.belowOrEqual(MAX_AGENDA_DETAIL_LENGTH);
    should(shown).be.below(12);
    should(lines.at(-1)).equal(`…and ${12 - shown} more.`);
    should(lines.filter(line => line.startsWith('- ')).every(line => line.endsWith('x'.repeat(400)))).be.true();
  });
});

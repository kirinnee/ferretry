import { describe, it } from 'bun:test';
import should from 'should';
import { tabText } from '../../../cli/lib/tab-text.ts';
import { agentItem } from './fixtures.ts';

describe('show --tab', () => {
  const item = agentItem('A4', 'plan the relay', {
    whereWeAre: '## Status\nBuilding.',
    decided: '- SQLite',
    body: 'The report.',
    tabs: [{ id: 'risks', name: 'Risks', body: 'The export may slip.' }],
  });

  it('should print one tab exactly as written, named by id or by name in any case', () => {
    should(tabText(item, 'main')).equal('## Status\nBuilding.');
    should(tabText(item, 'Where we are now')).equal('## Status\nBuilding.');
    should(tabText(item, 'BODY')).equal('The report.');
    should(tabText(item, ' risks ')).equal('The export may slip.');
    // The main tab of an item whose main tab holds only the decided points prints nothing it did not write.
    should(tabText(agentItem('A5', 'x', { decided: '- SQLite' }), 'main')).equal('');
  });

  it('should read a renamed tab by its new name or its kept id (review of &F923)', () => {
    const renamed = agentItem('A7', 'x', {
      tabs: [
        { id: 'status', name: 'Progress', body: 'The progress.' },
        { id: 'risks', name: 'Open risks', body: 'The status.' },
      ],
    });
    should(tabText(renamed, 'open RISKS')).equal('The status.');
    should(tabText(renamed, 'risks')).equal('The status.');
    should(tabText(renamed, 'status')).equal('The progress.');
  });

  it('should name the tabs it has when one is not there', () => {
    should(() => tabText(item, 'Decisions')).throw(
      '^A4 has no tab "Decisions": its tabs are "Where we are now" (main), "The full picture" (body), "Risks" (risks)',
    );
    should(() => tabText(agentItem('A6', 'x'), 'main')).throw('^A6 has no tabs yet');
  });
});

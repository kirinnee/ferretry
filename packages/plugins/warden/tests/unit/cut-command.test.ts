import { describe, it } from 'bun:test';
import should from 'should';
import { cutCommandNote, reviveMessage } from '../../daemon/lib/index.ts';

const DIED = '2026-12-19T12:00:00.000Z';

describe('the command a death cut off', () => {
  it('should tell an auto ferret what was cut and to check its effect before running it again', () => {
    // Act
    const note = cutCommandNote({ program: 'bun' }, 'auto');

    // Assert
    should(note).containEql('A shell call to bun was open');
    should(note).not.containEql('run build');
    should(note).containEql('Before you run it again, check what it already changed');
  });

  it('should give an interactive ferret the fact and no instruction', () => {
    // Act
    const note = cutCommandNote({ program: 'make' }, 'interactive');

    // Assert
    should(note).equal(
      'A shell call to make was open when your terminal ended, so it may have been cut off. Its arguments are omitted.',
    );
  });

  it('should ride on the revive message after the notice, for both modes, and be absent without one', () => {
    // Act
    const auto = reviveMessage({ kind: 'reboot' }, DIED, 'auto', undefined, { program: 'make' });
    const person = reviveMessage({ kind: 'reboot' }, DIED, 'interactive', undefined, { program: 'make' });
    const none = reviveMessage({ kind: 'reboot' }, DIED, 'auto');

    // Assert
    should(auto).containEql('it ended because the machine restarted');
    should(auto).containEql('\n\nA shell call to');
    should(person).containEql('\n\nA shell call to');
    should(person).not.containEql('Before you run it again');
    should(none).not.containEql('cut off');
  });
});

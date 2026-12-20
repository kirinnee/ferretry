import { describe, it } from 'bun:test';
import should from 'should';
import { CUT_COMMAND_SHOWN, cutCommandNote, reviveMessage } from '../../daemon/lib/index.ts';

const DIED = '2026-12-19T12:00:00.000Z';

describe('the command a death cut off', () => {
  it('should tell an auto ferret what was cut and to check its effect before running it again', () => {
    // Act
    const note = cutCommandNote({ command: '  bun run build  ' }, 'auto');

    // Assert
    should(note).containEql('it was cut off: bun run build\n');
    should(note).containEql('Before you run it again, check what it already changed');
  });

  it('should give an interactive ferret the fact and no instruction', () => {
    // Act
    const note = cutCommandNote({ command: 'make' }, 'interactive');

    // Assert
    should(note).equal(
      'This command was running, or waiting to run, when your terminal ended, so it was cut off: make',
    );
  });

  it('should cut a very long command short', () => {
    // Act
    const note = cutCommandNote({ command: 'x'.repeat(CUT_COMMAND_SHOWN + 50) }, 'interactive');

    // Assert
    should(note.endsWith(`${'x'.repeat(CUT_COMMAND_SHOWN)}…`)).equal(true);
  });

  it('should ride on the revive message after the notice, for both modes, and be absent without one', () => {
    // Act
    const auto = reviveMessage({ kind: 'reboot' }, DIED, 'auto', undefined, { command: 'make' });
    const person = reviveMessage({ kind: 'reboot' }, DIED, 'interactive', undefined, { command: 'make' });
    const none = reviveMessage({ kind: 'reboot' }, DIED, 'auto');

    // Assert
    should(auto).containEql('it ended because the machine restarted');
    should(auto).containEql('\n\nThis command was running');
    should(person).containEql('\n\nThis command was running');
    should(person).not.containEql('Before you run it again');
    should(none).not.containEql('cut off');
  });
});

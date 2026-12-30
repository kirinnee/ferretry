import { describe, it } from 'bun:test';
import should from 'should';
import { builtFirstLeft, builtFirstWord } from '../../../daemon/lib/work/built-first-left.ts';
import { boardTask } from '../../support/board.ts';

const task = boardTask({ id: 'F3' as never, title: 'Green badge', owner: 'f-nova' as never, assignee: null });

describe('work that nobody planned or looked at, and its ferret has stopped', () => {
  it('should start nobody for it: one above hears it, else it stands on the task', async () => {
    const word = builtFirstWord('built-first:F3:before', task, 'before', 'Nova', {});
    should(word).containDeep({ key: 'built-first:F3:before', ferret: 'f-nova', startsNobody: true, onlyToRead: true });
    should(await word.settled()).be.false();
    should(await word.leadLine('Nova'))
      .startWith('&F3 (Green badge): Nova built something that nobody reviewed.')
      .and.containEql('Nothing is asked of you.');
  });
  it('should say what is missing, and with Loops off no word of a second look', () => {
    should(builtFirstLeft('before', 'Nova', {}).toRead).containEql('no plan you said yes to.');
    should(builtFirstLeft('work', 'Nova', {}).toRead).containEql('its rounds were never started');
    const off = builtFirstLeft('before', 'Nova', { noRounds: 'off' });
    should(off.line).equal('Nova built something with no plan you said yes to.');
    should(`${off.line} ${off.toRead}`).not.match(/review|nobody else/u);
    should(builtFirstWord('built-first:F3:before', task, 'before', 'Nova', { noRounds: 'off' }).what).containEql(
      'with no plan',
    );
  });
});

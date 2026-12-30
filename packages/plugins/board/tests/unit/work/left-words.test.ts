import { describe, it } from 'bun:test';
import should from 'should';
import { autonomyWhat, autonomyWord } from '../../../daemon/lib/work/autonomy-word.ts';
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

describe('whether the ferrets of a topic ask each time', () => {
  it('should be one word to its lead, which decides, and stand on the task when nobody hears it', async () => {
    const left: string[][] = [];
    const draft = { topic: { ferret: 'f-nova', id: 'A7' as never }, task, tasks: [task] };
    const put = async (...words: string[]) => void left.push(words);
    const word = autonomyWord({ ...draft, title: 'Badges', put });
    should(word).containDeep({ key: 'autonomy:A7', task: 'F3', ferret: 'f-nova', what: autonomyWhat(draft.topic) });
    should(word.startsNobody).be.true();
    should(word.line).containEql('the topic A7 (“Badges”)').and.endWith('You decide.');
    should(await word.leadLine('Nova')).equal(word.line);
    should(await word.settled()).be.false();
    await word.leave();
    should(left[0]?.[1]).startWith('Every plan on the topic “Badges” comes to you');
    await autonomyWord({ ...draft, title: undefined, put }).leave();
    should(left[1]?.[1]).startWith('Every plan on its topic comes to you');
  });
});

import { describe, it } from 'bun:test';
import should from 'should';
import { goneWord } from '../../src/lib/gone-words.ts';

const FLAGS =
  'fy: `--loop`, `--loop-why`, `--loop-said` are gone. A task knows no loop any more, and nothing was triaged. For a loop, start one after the plan: `fy round start`. Type: ';
const VERB =
  'fy: `fy task loop` is gone. A task knows no loop any more: a loop runs only when somebody starts one, with `fy round start`. What you wanted to say goes on the task as a note. Type: ';

describe('the words of the Board that are gone', () => {
  it('should refuse a triage with a loop answer with the same line typed again without it', () => {
    const size = ['--kind', 'make', '--size', 'small', '--risk', 'low'];
    should(
      goneWord('fy', [
        ...['task', 'triage', 'F12', ...size, '--loop', 'yes', '--loop-why', 'it `hurts`'],
        ...['--title', 'Salt & pepper', '--loop-said=loop it', '--emergency'],
      ]),
    ).equal(`${FLAGS}fy task triage F12 --kind make --size small --risk low --title 'Salt & pepper' --emergency`);
    should(goneWord('fy', ['task', 'triage', 'F12', ...size])).be.undefined();
  });

  it('should refuse fy task loop, and lose none of the words that were typed', () => {
    should(goneWord('fy', ['task', 'loop', '&F12', 'no', '--why', 'easy to see', '--said', "don't loop $(it)"])).equal(
      `${VERB}fy task note '&F12' 'loop: no. easy to see. the owner said: don'\\''t loop $(it)'`,
    );
    should(goneWord('fy', ['task', 'loop', '--json', 'F12', 'yes'])).equal(`${VERB}fy task note F12 'loop: yes'`);
    should(goneWord('fy', ['task', 'loop'])).equal(`${VERB}fy task note <task> 'loop: no'`);
  });
});

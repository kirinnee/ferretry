import { describe, it } from 'bun:test';
import should from 'should';
import { goneWord } from '../../src/lib/gone-words.ts';

describe('what a ferret pastes from a sentence', () => {
  /** The line after "Type: ", run by a real sh with fy as a function that prints each word it is given on a line of its own. */
  const readBack = (sentence: string): string[] => {
    const line = sentence.slice(sentence.indexOf('Type: ') + 'Type: '.length);
    const ran = Bun.spawnSync(['sh', '-c', `fy() { for word in "$@"; do printf '%s\\n' "$word"; done; }; ${line}`], {
      stderr: 'pipe',
    });
    should(ran.stderr.toString()).equal('');
    return ran.stdout.toString().trimEnd().split('\n');
  };

  it('should read back as the words that were typed, a backtick, a command substitution and quotes included, and run nothing', () => {
    const typed = 'the `rm` step is $(touch /tmp/gone-words-ran) wrong, it\'s "bad"';
    const said = goneWord('fy', [
      'round',
      'design',
      'F12',
      '--decision',
      'patch',
      '--invariant',
      'one',
      '--why',
      typed,
    ]);

    should(readBack(said as string)).deepEqual(['task', 'note', 'F12', `patch: one (${typed})`]);
  });

  it('should read back a line typed again with a quote and a new line in a word, each word whole', () => {
    const said = goneWord('fy', [
      'round',
      'start',
      'F12',
      '--folder',
      "/w/it's",
      '--builder',
      'a\nb',
      '--fixer',
      'x',
      '--reviewer',
      '$(id)',
    ]);

    should(readBack(said as string)).deepEqual([
      'round',
      'start',
      'F12',
      '--folder',
      "/w/it's",
      '--builder',
      'a',
      'b',
      '--reviewer',
      '$(id)',
    ]);
  });

  it('should read back a triage typed with a loop answer, each other word whole', () => {
    const typed = 'it `hurts`, $(touch /tmp/gone-words-ran), it\'s "his"';
    const triage = goneWord('fy', [
      ...['task', 'triage', '&F12', '--loop', 'yes', '--loop-why', typed, '--title', typed, '--size=small'],
    ]);
    should(readBack(triage as string)).deepEqual(['task', 'triage', '&F12', '--title', typed, '--size=small']);
  });
});

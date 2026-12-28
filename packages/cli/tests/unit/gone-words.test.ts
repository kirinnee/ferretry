import { describe, it } from 'bun:test';
import should from 'should';
import { goneWord } from '../../src/lib/gone-words.ts';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld } from './fakes.ts';

const DESIGN =
  'fy: `fy round design` is gone. A loop no longer stops to ask for a design review, so nobody answers one. If you were told to, write your opinion on the task. Type: ';
const START =
  "fy: `--fixer`, `--verifier` are gone. The builder's runtime repairs what the reviewers find, and the first reviewer's runtime verifies it. Type: ";

describe('the words of Loops that are gone', () => {
  it('should refuse fy round design with the whole line that says it where the owner reads it, the typed words carried over', () => {
    should(
      goneWord('fy', [
        'round',
        'design',
        'F12',
        '--decision',
        'patch',
        '--invariant',
        'every write is checked',
        '--why',
        'the approach holds',
      ]),
    ).equal(`${DESIGN}fy task note F12 'patch: every write is checked (the approach holds)'`);
  });

  it('should leave placeholders where the design flags were not typed, and escape what was typed', () => {
    should(goneWord('fy', ['round', 'design', 'F12', '--why=say "so"'])).equal(
      `${DESIGN}fy task note F12 '<patch or redesign>: <the one invariant> (say "so")'`,
    );
  });

  it('should refuse --fixer and --verifier of fy round start with the same line typed again without them', () => {
    should(
      goneWord('fy', [
        'round',
        'start',
        'F12',
        '--folder',
        '/work/a b',
        '--builder',
        'claude',
        '--fixer',
        'codex',
        '--reviewer',
        'codex',
        '--verifier=claude-work',
        '--json',
      ]),
    ).equal(`${START}fy round start F12 --folder '/work/a b' --builder claude --reviewer codex --json`);
  });

  it('should say the same for fy help round design and fy round design --help', () => {
    should(goneWord('fy', ['help', 'round', 'design'])).startWith(DESIGN);
    should(goneWord('fy', ['round', 'design', '--help'])).startWith(DESIGN);
  });

  it('should keep the task that was typed after a flag, and name a placeholder where none was typed', () => {
    should(goneWord('fy', ['round', 'design', '--decision', 'patch', 'F12'])).startWith(`${DESIGN}fy task note F12 `);
    should(goneWord('fy', ['round', 'design'])).equal(
      `${DESIGN}fy task note <task> '<patch or redesign>: <the one invariant> (<why>)'`,
    );
  });

  it('should treat what stands after a lone -- as text, never as a flag, and keep it when the line is typed again', () => {
    should(goneWord('fy', ['round', 'start', 'F12', '--', '--fixer'])).be.undefined();
    should(goneWord('fy', ['round', 'start', 'F12', '--fixer', 'a', '--', '--fixer', 'b'])).equal(
      `${START}fy round start F12 -- --fixer b`,
    );
  });

  it('should let a line with none of them through, and every other verb', () => {
    should(
      goneWord('fy', ['round', 'start', 'F12', '--folder', '.', '--builder', 'a', '--reviewer', 'b']),
    ).be.undefined();
    should(goneWord('fy', ['round', 'show', 'F12'])).be.undefined();
    should(goneWord('fy', ['task', 'show', 'F12'])).be.undefined();
    should(goneWord('fy', [])).be.undefined();
  });

  it('should let a verb that a plugin really declares win over a gone verb of that name, but never over a gone flag', () => {
    const declared = (words: readonly string[]): boolean =>
      words.join(' ') === 'round design' || words.join(' ') === 'round start';
    should(goneWord('fy', ['round', 'design', 'F12'], declared)).be.undefined();
    should(goneWord('fy', ['round', 'start', 'F12', '--fixer', 'a'], declared)).startWith(START);
  });
});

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
});

describe('a gone word typed at the program', () => {
  it('should be refused with the sentence, exit 2, and reach no daemon', async () => {
    const { world, io, transport, connects } = fakeWorld();

    const code = await runFy(
      ['round', 'start', 'F12', '--folder', '/w', '--builder', 'a', '--fixer', 'b', '--reviewer', 'c'],
      world,
    );

    should(code).equal(2);
    should(io.stderr()).equal(`${START}fy round start F12 --folder /w --builder a --reviewer c\n`);
    should(io.stdout()).equal('');
    should(connects).be.empty();
    should(transport.sent).be.empty();
  });
});

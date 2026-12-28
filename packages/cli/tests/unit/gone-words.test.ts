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

  it('should refuse the loop flags of fy task triage with the same line typed again without them, and fy task loop with a command that does no more than reading', () => {
    should(
      goneWord('fy', [
        'task',
        'triage',
        'F7',
        '--kind',
        'make',
        '--loop',
        'yes',
        '--loop-why',
        'a mistake would hurt',
        '--json',
      ]),
    ).equal(
      'fy: `--loop`, `--loop-why`, `--loop-said` are gone. A task knows no loop any more, and nothing was triaged. Type: fy task triage F7 --kind make --json',
    );
    should(goneWord('fy', ['task', 'triage', 'F7', '--loop=no'])).startWith('fy: `--loop`');
    should(goneWord('fy', ['task', 'triage', 'F7', '--kind', 'make'])).be.undefined();
    should(goneWord('fy', ['task', 'loop', '&F7', 'yes', '--why', 'x'])).equal(
      'fy: `fy task loop` is gone. A task knows no loop any more, so there is nothing to answer. Whoever wants a loop starts one with `fy round start`, which starts paid ferrets: it is not pasted here. Type: fy task show &F7',
    );
    should(goneWord('fy', ['task', 'loop'])).endWith('Type: fy task show <task>');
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

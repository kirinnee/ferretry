import { describe, it } from 'bun:test';
import should from 'should';
import { composerInput, readComposer, showsPayload } from '../../../../daemon/lib/tmux/composer-screen.ts';

/**
 * A `|` in a message is the person's text, not the frame of a box (found by shona, 7 of 7: a message with `|` at the end
 * of a row was typed into Claude's box and never sent, because the text read back lost the `|` and was not the text typed).
 * The frame is stripped only when the composer's own prompt row starts with one: `│ > hello │`.
 */
describe('a pipe in a typed message is not a box frame', () => {
  const RULE = '─'.repeat(40);
  const claude = (...rows: readonly string[]): string => [RULE, ...rows, RULE, '  ⏵⏵ bypass permissions on'].join('\n');
  const read = (frame: string) => readComposer(frame, { x: 2, y: 1 });

  it('should keep a `|` that ends a row (the message wrapped right after it)', () => {
    should(read(claude('❯ left | right |', '  the rest of it'))?.text).equal('left | right |\nthe rest of it');
  });

  it('should keep a `|` that starts a wrapped row', () => {
    should(read(claude('❯ first part of the row', '  | second part'))?.text).equal(
      'first part of the row\n| second part',
    );
  });

  it('should keep a one-row table as typed', () => {
    should(read(claude('❯ | name | size |'))?.text).equal('| name | size |');
  });

  it('should keep a three-row table as typed', () => {
    const rows = ['| name | size |', '|------|------|', '| a    | 1    |'];
    should(read(claude(`❯ ${rows[0]}`, `  ${rows[1]}`, `  ${rows[2]}`))?.text).equal(rows.join('\n'));
  });

  it('should keep a message that is only a pipe, and one made of a box-drawing bar', () => {
    should(read(claude('❯ |'))?.text).equal('|');
    should(read(claude('❯ │ kept │'))?.text).equal('│ kept │');
  });

  it('should still show the typed text to the payload proof: a message ending in a pipe is its own text', () => {
    const frame = claude('❯ run a | b |');
    const reading = readComposer(frame, { x: 15, y: 1 });
    should(showsPayload(composerInput(reading), 'run a | b |')).be.true();
  });

  it("should keep a pipe at the wrap in Codex's composer too (`›`, no rule under the box)", () => {
    const frame = ['› aaaa bbbb |', '  grep -n x', '', '  gpt-5 default · ~/work'].join('\n');
    should(readComposer(frame, { x: 12, y: 1 })?.text).equal('aaaa bbbb |\ngrep -n x');
    should(readComposer(['› | a | b |', '  |---|---|'].join('\n'), { x: 12, y: 1 })?.text).equal(
      '| a | b |\n|---|---|',
    );
  });

  it('should still lose the frame of a BOXED composer (Codex, an older Claude), both ends and wrapped rows', () => {
    should(readComposer(['╭────────╮', '│ > hello │', '╰────────╯'].join('\n'), { x: 9, y: 1 })?.text).equal('hello');
    const wrapped = ['╭──────────╮', '│ > hello    │', '│   world |  │', '╰──────────╯'].join('\n');
    should(readComposer(wrapped, { x: 9, y: 2 })?.text).equal('hello\nworld |');
    should(readComposer(['| > hello |'].join('\n'), { x: 9, y: 0 })?.text).equal('hello');
  });

  it('should keep a pipe the person typed FIRST in a boxed composer: only the closing sign is the frame', () => {
    should(readComposer('│ > | grep x │', { x: 12, y: 0 })?.text).equal('| grep x');
    should(readComposer('│ > | name | size | │', { x: 20, y: 0 })?.text).equal('| name | size |');
    should(readComposer(['│ > | grep x   │', '│   | second   │'].join('\n'), { x: 12, y: 1 })?.text).equal(
      '| grep x\n| second',
    );
  });

  it('should leave an empty box and the placeholder as they were', () => {
    should(readComposer(['│ > │'].join('\n'), { x: 4, y: 0 })).deepEqual({
      text: '',
      placeholder: false,
      pasted: false,
    });
    should(readComposer('❯ ', { x: 2, y: 0 })).deepEqual({ text: '', placeholder: false, pasted: false });
    should(readComposer(claude('❯ Try "fix lint errors"'), { x: 2, y: 1, ink: 'dim' })?.placeholder).be.true();
  });
});

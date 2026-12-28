import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { composerInput, readComposer, showsPayload } from '../../../../daemon/lib/tmux/composer-screen.ts';
import { classifySubmit, composerLanding, occupiedComposer } from '../../../../daemon/lib/tmux/delivery.ts';

/**
 * REAL boxes with a "|" in the typed text, captured from Claude Code 2.1.353 and Codex 0.170.0 (made-up model, made-up
 * words, nothing sent) at 80 and 40 columns: the text stands in the box exactly as typed, whatever the wrap does to the
 * rows. Each case is a plain `capture-pane -p` frame (`pipe-<tool>-<width>-<case>.txt`), the cursor tmux reported
 * (`.cursor`, `x|y`) and the text that was typed (`.typed.txt`, with the mode it was typed in on its last line).
 */
const FIXTURES = join(import.meta.dir, '../../../fixtures/composer');

interface Case {
  readonly visible: string;
  readonly x: number;
  readonly y: number;
  readonly typed: string;
  readonly lines: boolean;
}

function load(name: string): Case {
  const base = join(FIXTURES, `pipe-${name}`);
  const [x, y] = readFileSync(`${base}.cursor`, 'utf8').trim().split('|').map(Number);
  const typedRows = readFileSync(`${base}.typed.txt`, 'utf8').split('\n');
  const mode = typedRows.findIndex(row => row.startsWith('(mode '));
  return {
    visible: readFileSync(`${base}.txt`, 'utf8'),
    x: x as number,
    y: y as number,
    typed: typedRows.slice(0, mode).join('\n'),
    lines: typedRows[mode]?.startsWith('(mode lines') ?? false,
  };
}

const CASES = [
  'claude-80-a-bar-after-wrap',
  'claude-80-b-filler-w-minus-4',
  'claude-80-c2-table-typed-as-lines',
  'claude-80-d-ends-with-bar',
  'claude-40-b-filler-w-minus-4',
  'codex-80-a-bar-after-wrap',
  'codex-80-b-filler-w-minus-3',
  'codex-80-c2-table-typed-as-lines',
  'codex-80-d-ends-with-bar',
] as const;

/** The same message drawn at 80 and at 40 columns: a pane resized between typing and Enter wraps it elsewhere. */
const RESIZED = [
  'claude-80-a-bar-after-wrap',
  'claude-40-a-bar-after-wrap',
  'codex-80-a-bar-after-wrap',
  'codex-40-a-bar-after-wrap',
] as const;

describe('a pipe in a typed message, read from real Claude and Codex boxes', () => {
  it.each(CASES)('should read %s back as the text that was typed', name => {
    const shot = load(name);

    const composer = readComposer(shot.visible, { x: shot.x, y: shot.y });

    should(composer?.placeholder).be.false();
    should(showsPayload(composerInput(composer), shot.typed)).be.true();
    if (shot.lines) should(composer?.text).equal(shot.typed);
  });

  it.each(CASES)('should prove %s landed before Enter and count it as an occupied composer afterwards', name => {
    const shot = load(name);
    const frame = {
      alive: true,
      dead: false,
      promptReady: false,
      cursorX: shot.x,
      cursorY: shot.y,
      visible: shot.visible,
    };

    should(composerLanding(frame, shot.typed, false)).equal('chars');
    should(occupiedComposer(frame)).not.be.undefined();
  });

  it.each(RESIZED)(
    'should say holding, never delivered, for %s when Enter was swallowed: the wrap moved, the text did not',
    name => {
      const shot = load(name);
      const frame = {
        alive: true,
        dead: false,
        promptReady: false,
        cursorX: shot.x,
        cursorY: shot.y,
        visible: shot.visible,
      };

      should(classifySubmit(frame, shot.typed, 'chars')).deepEqual({ kind: 'holding' });
      should(composerLanding(frame, shot.typed, false)).equal('chars');
    },
  );
});

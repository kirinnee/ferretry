/**
 * `## Fits with the open work` — the form (`contract/work/fits.ts`): four line kinds, every fault at once, the lines to copy that
 * pass once the ferret's own words are in, and the line the Board writes itself for an empty project.
 */
import { describe, expect, it } from 'bun:test';
import {
  FITS_EMPTY_PROJECT_LINE,
  FITS_SECTION,
  fitsCopyBlock,
  fitsTasks,
  hasFitsSection,
  readFits,
  requiredSections,
  specTemplate,
  withEmptyProjectLine,
} from '../../../contract/index.ts';
import { fitsPlanLines, yesAlsoLines } from '../../../contract/work/fits-yes.ts';

const spec = (...lines: string[]): string =>
  `# Make spec\n\n## Goal\n\nShip it.\n\n## ${FITS_SECTION}\n\n${lines.join('\n')}\n`;

describe('readFits: the four forms', () => {
  it('reads joins, replaces, waits for and nothing fits, with or without a bullet', () => {
    const read = readFits(
      spec('- joins &F12: same screen', 'replaces &F9: older try', '* waits for &F7: needs its types'),
    );
    expect(read.faults).toEqual([]);
    expect(read.lines.map(line => [line.kind, line.task, line.why])).toEqual([
      ['joins', 'F12', 'same screen'],
      ['replaces', 'F9', 'older try'],
      ['waits', 'F7', 'needs its types'],
    ]);
    expect(readFits(spec('- nothing fits: no other task touches the login')).lines).toEqual([
      { kind: 'nothing', why: 'no other task touches the login', byFerretry: false },
    ]);
  });

  it('is case blind on the verbs and on the id', () => {
    expect(readFits(spec('- WAITS FOR &f7: later')).faults).toEqual([]);
  });

  it('marks a line the Board wrote itself', () => {
    const read = readFits(withEmptyProjectLine('## Goal\n\nShip it.\n'));
    expect(read.faults).toEqual([]);
    expect(read.lines).toEqual([{ kind: 'nothing', why: 'no other open task', byFerretry: true }]);
    expect(FITS_EMPTY_PROJECT_LINE).toContain('(written by Ferretry)');
  });
});

describe('readFits: every fault comes back at once', () => {
  it('names a missing section, and an empty one, with how to say it', () => {
    for (const text of ['## Goal\n\nx\n', `## Goal\n\nx\n\n## ${FITS_SECTION}\n\n`]) {
      const read = readFits(text);
      expect(read.lines).toEqual([]);
      expect(read.faults).toHaveLength(1);
      expect(read.faults[0]).toContain('nothing fits');
    }
    expect(hasFitsSection('## Goal\n\nx\n')).toBe(false);
    expect(hasFitsSection(spec('- nothing fits: alone'))).toBe(true);
  });

  it('reports each bad line and each shape fault in one list', () => {
    const read = readFits(
      spec(
        'it fits somewhere',
        '- joins F12: no sigil',
        '- replaces &F9:',
        '- waits for &F7: ok',
        '- waits for &F7: twice',
        '- joins &F1: one',
        '- joins &F2: two',
        '- nothing fits: and more',
      ),
    );
    expect(read.faults.length).toBeGreaterThanOrEqual(6);
    const all = read.faults.join('\n');
    expect(all).toContain('none of the four forms');
    expect(all).toContain('names no task');
    expect(all).toContain('needs its reason');
    expect(all).toContain('&F7 is named twice');
    expect(all).toContain('one `joins` line');
    expect(all).toContain('"nothing fits" stands alone');
  });

  it('refuses the angle brackets of the template as words', () => {
    const read = readFits(spec('- nothing fits: <one sentence: why none is alike>', '', '- waits for &F7: <why>'));
    expect(read.faults.join('\n')).toContain('write your own words');
  });

  it('does not read a heading shown inside a code block as the section', () => {
    expect(readFits('## Goal\n\nx\n\n```\n## Fits with the open work\n- nothing fits: a\n```\n').lines).toEqual([]);
  });
});

describe('the lines to copy', () => {
  it('name the nearest task when there is one, and pass once the ferret writes its own words', () => {
    const block = fitsCopyBlock('F7');
    expect(block).toContain('## Fits with the open work');
    expect(block).toContain('waits for &F7');
    // "nothing fits" is the first block, and each block alone is a plan the Board accepts once the words are written.
    expect(block.indexOf('nothing fits')).toBeLessThan(block.indexOf('waits for &F7'));
    const [alone, waits] = block.split('If &F7 has to be finished first, copy this instead:');
    expect(readFits(alone?.replace(/<[^>]*>/u, 'nothing is alike') ?? '').faults).toEqual([]);
    expect(readFits(waits?.replace(/<[^>]*>/u, 'it needs the types first') ?? '').faults).toEqual([]);
    expect(readFits(fitsCopyBlock().replace(/<[^>]*>/u, 'nothing is alike')).faults).toEqual([]);
  });
});

describe('fitsTasks', () => {
  it('lists each task once, in the order written', () => {
    expect(fitsTasks(readFits(spec('- waits for &F7: a', '- joins &F2: b')).lines)).toEqual(['F7', 'F2']);
  });
});

describe('the template', () => {
  it('shows the section for a make plan, never asks it of the other kinds, and never lets validateSpec ask for it', () => {
    expect(specTemplate('make')).toContain(`## ${FITS_SECTION}`);
    expect(specTemplate('find-out')).not.toContain(FITS_SECTION);
    expect(specTemplate('act')).not.toContain(FITS_SECTION);
    // The validator's table asks only when told; the fit gate judges the section, with its own sentence and its lines to copy.
    expect(requiredSections('make', 'full')).not.toContain(FITS_SECTION);
    expect(requiredSections('make', 'full', { fits: true })).toContain(FITS_SECTION);
  });
});

describe('a line copied with its backticks', () => {
  it('is read as written, and a long reason is cut on the owner’s item', () => {
    expect(readFits('## Fits with the open work\n\n`joins &F12: same screen`\n').faults).toEqual([]);
    const long = 'a very long reason '.repeat(30);
    const lines = fitsPlanLines([{ kind: 'joins', task: 'F12', why: long, byFerretry: false }], () => 'Login page');
    expect(lines[1]?.length).toBeLessThan(200);
    expect(lines[1]?.endsWith('…')).toBe(true);
  });
});

describe('the closing rows come first on the item', () => {
  it('puts what closes a task above the waits, so it never falls into "and N more"', () => {
    const rows = [
      { kind: 'waits' as const, id: 'F2', title: 'A', building: false },
      { kind: 'waits' as const, id: 'F3', title: 'B', building: false },
      { kind: 'waits' as const, id: 'F4', title: 'C', building: false },
      { kind: 'replaces' as const, id: 'F9', title: 'Old', building: false },
    ];
    const lines = yesAlsoLines(rows);
    expect(lines[1]).toContain('closes Old');
    expect(lines.at(-1)).toBe('- and 1 more');
  });
});

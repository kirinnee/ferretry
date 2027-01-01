import { describe, expect, it } from 'bun:test';
import { closesBox, DIAGRAM_WORDS, DRAWN_PART_WORDS, opensDrawnBox, opensDrawnFence } from '../../src/drawn-parts.ts';

describe('the line that opens a drawn part', () => {
  it('is a fence with a word of the lists, whatever stands behind it, or data a reader opens', () => {
    for (const word of [...DIAGRAM_WORDS, ...DRAWN_PART_WORDS, 'terminal', 'chart'])
      expect(opensDrawnFence(`${word} title="The shed"`), word).toBe(true);
    expect(opensDrawnFence('json explore')).toBe(true);
    for (const info of ['', 'ts', 'json', 'mermaid', 'Chart', 'svg', 'references', 'codewalk', 'tabs', 'human'])
      expect(opensDrawnFence(info), info).toBe(false);
  });

  it('or a box of tabs or of rows that open, up to three colons alone', () => {
    expect([':::tabs', ':::accordion title="More"', '::: tabs', ':::llm'].map(opensDrawnBox)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([':::', ':::  ', ':::tabs'].map(closesBox)).toEqual([true, true, false]);
  });
});

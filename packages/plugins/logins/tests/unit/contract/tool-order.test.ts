/** The ONE order tools are offered in: the seven, then Copilot and dsh, then whatever a later plugin adds, in arrival order. */
import { describe, expect, it } from 'bun:test';
import { inToolOrder, TOOL_ORDER, toolRank } from '../../../contract/tool-order.ts';

describe('the tool order', () => {
  it('names the seven first, then Copilot and dsh', () => {
    expect(TOOL_ORDER).toEqual([
      'claude-code',
      'codex',
      'antigravity',
      'kiro',
      'opencode',
      'ferretry-free',
      'ferretry-strict',
      'copilot',
      'dsh',
    ]);
  });

  it('sorts any list into it, and keeps tools it does not name after, in arrival order', () => {
    const keys = ['later-b', 'dsh', 'ferretry-strict', 'later-a', 'kiro', 'claude-code'];
    expect(inToolOrder(keys, key => key)).toEqual([
      'claude-code',
      'kiro',
      'ferretry-strict',
      'dsh',
      'later-b',
      'later-a',
    ]);
  });

  it('ranks an unnamed tool after every named one', () => {
    expect(toolRank('dsh')).toBeLessThan(toolRank('something-new'));
  });
});

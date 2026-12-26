/**
 * The two bash functions Ferretry's own pkill and killall travel as (`BASH_FUNC_pkill%%`, `BASH_FUNC_killall%%`): one spelling,
 * and nothing for a folder that is not an absolute one. That a real bash reads them is the integration tier's case.
 */
import { describe, expect, it } from 'bun:test';
import { ownKillFunctionVariables } from '../../../contract/index.ts';

describe('ownKillFunctionVariables', () => {
  it('names exactly the two functions and calls our files by absolute path', () => {
    expect(ownKillFunctionVariables('/state/own-kill')).toEqual({
      'BASH_FUNC_pkill%%': `() { '/state/own-kill/pkill' "$@"; }`,
      'BASH_FUNC_killall%%': `() { '/state/own-kill/killall' "$@"; }`,
    });
  });

  it('doubles a single quote inside the quotes', () => {
    expect(ownKillFunctionVariables(`/a b/it's`)['BASH_FUNC_pkill%%']).toBe(`() { '/a b/it'\\''s/pkill' "$@"; }`);
  });

  it('gives nothing for a folder that is relative, empty or holds a control character', () => {
    for (const folder of ['', 'own-kill', './x', '/a\nb', '/a\u0000b'])
      expect(ownKillFunctionVariables(folder)).toEqual({});
  });
});

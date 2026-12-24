/**
 * The two bash functions Ferretry's own pkill and killall travel as (`BASH_FUNC_pkill%%`, `BASH_FUNC_killall%%`): one spelling,
 * quoted for any folder, and nothing for a folder that is not one. A real bash reads what this writes.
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

  it('quotes a folder with a space or a single quote so bash reads the same path', async () => {
    const folder = `/tmp/our folder's own`;
    const env = ownKillFunctionVariables(folder);
    const run = Bun.spawn(['bash', '-c', 'type -t pkill; declare -f pkill'], {
      env: { ...env, PATH: '/usr/bin:/bin' },
      stdout: 'pipe',
    });
    const out = await new Response(run.stdout).text();
    expect(out.split('\n')[0]).toBe('function');
    expect(out).toContain(`'/tmp/our folder'\\''s own/pkill'`);
  });

  it('gives nothing for a folder that is relative, empty or holds a control character', () => {
    for (const folder of ['', 'own-kill', './x', '/a\nb', '/a\u0000b'])
      expect(ownKillFunctionVariables(folder)).toEqual({});
  });
});

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OWN_KILL_ENV } from '@ferretry/core-ferrets/contract';
import { CLAUDE_SIGNAL_HOOKS, claudeOwnKillCommand } from '../../../daemon/lib/harness/signal-hook.ts';

/**
 * The SessionStart hook that puts Ferretry's own pkill and killall in Claude's shell as two FUNCTIONS (no PATH change). It is
 * run here the way Claude runs a hook (`sh -c <text>`) against a made-up environment file; the files it names are made up and
 * only their names are looked at, never run.
 */
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fy-own-kill-hook-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (env: Record<string, string>): { code: number; out: string; err: string } => {
  const result = Bun.spawnSync(['sh', '-c', claudeOwnKillCommand()], {
    env: { PATH: '/usr/bin:/bin', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: result.exitCode,
    out: new TextDecoder().decode(result.stdout),
    err: new TextDecoder().decode(result.stderr),
  };
};

const shells = ['bash', 'zsh'].filter(name => Bun.which(name) !== null);

describe('the hook', () => {
  test('is the last SessionStart group, for every source, beside the two reports', () => {
    const groups = CLAUDE_SIGNAL_HOOKS.SessionStart;
    expect(groups.at(-1)).toEqual({ hooks: [{ type: 'command', command: claudeOwnKillCommand() }] });
    expect(groups.at(-1)).not.toHaveProperty('matcher');
  });

  test('prints nothing, exits 0 and writes nothing without CLAUDE_ENV_FILE or without the folder', () => {
    const file = join(root, 'never');
    expect(run({ [OWN_KILL_ENV]: '/x' })).toEqual({ code: 0, out: '', err: '' });
    expect(run({ CLAUDE_ENV_FILE: file })).toEqual({ code: 0, out: '', err: '' });
    expect(run({ CLAUDE_ENV_FILE: file, [OWN_KILL_ENV]: 'relative' })).toEqual({ code: 0, out: '', err: '' });
    expect(() => statSync(file)).toThrow();
  });

  for (const shell of shells) {
    test(`${shell}: a folder with a space and a quote becomes two functions that call our files by absolute path, and an alias of the person's does not break the file`, () => {
      const folder = join(root, `it's a folder ${shell}`);
      mkdirSync(folder, { recursive: true });
      for (const name of [['pk', 'ill'].join(''), ['kill', 'all'].join('')]) {
        writeFileSync(join(folder, name), `#!/bin/sh\necho "OURS ${name} $*"\n`);
        chmodSync(join(folder, name), 0o755);
      }
      const envFile = join(root, `env-${shell}.sh`);
      writeFileSync(envFile, '# a line from another hook\n');
      expect(run({ CLAUDE_ENV_FILE: envFile, [OWN_KILL_ENV]: folder })).toEqual({ code: 0, out: '', err: '' });
      expect(readFileSync(envFile, 'utf8')).toStartWith(
        '# a line from another hook\n: ferretry own-kill begin\nfunction pkill {',
      );
      // the person's own alias comes first in their file; our two lines after it must still be read
      const probe = `alias pkill='pkill -f'\nalias killall='killall -q'\nsetopt aliases 2>/dev/null; shopt -s expand_aliases 2>/dev/null\n. ${JSON.stringify(envFile)}\npkill one\nkillall two\ntype pkill | head -1 | cut -c1-12\n`;
      const result = Bun.spawnSync([Bun.which(shell) ?? shell, '-c', probe], {
        env: { PATH: '/usr/bin:/bin' },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const out = new TextDecoder().decode(result.stdout);
      // the person's alias comes first and adds its own option; the function still runs our file by its absolute path
      expect(out).toMatch(/OURS pkill (-f )?one/u);
      expect(out).toMatch(/OURS killall (-q )?two/u);
    });
  }
});

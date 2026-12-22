import { describe, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { launchCommand } from '../../daemon/lib/harness/launch.ts';

/**
 * The process Claude is exec’d as (O11b, keys 5-9 end to end), proved by RUNNING the launch (the unit tier starts no program):
 * the real `env` and seed shell exec a stand-in for `claude`, which prints the environment it was started with. What the
 * launch argv carries for the same keys is the unit file of this name.
 */
describe('the process Claude is exec’d as (O11b, keys 5-9 end to end)', () => {
  /** A stand-in for `claude` that prints what it was started with, so the argv is proved by running it. */
  const run = async (
    parent: Record<string, string>,
    options: { permissionMode?: 'auto' | 'skip'; dangerousRmWaiver?: boolean },
  ): Promise<Record<string, string>> => {
    const folder = mkdtempSync(join(tmpdir(), 'fy-o11b-'));
    try {
      const binary = join(folder, 'claude');
      writeFileSync(
        binary,
        '#!/bin/sh\nfor n in CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY CLAUDE_CODE_DISABLE_INLINE_SHELL_RM_PROMPT CLAUDE_CODE_DISABLE_MOUNTED_DRIVE_RM_PROMPT CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS; do\n  eval "v=\\${$n-unset}"\n  echo "$n=$v"\ndone\n',
        { mode: 0o755 },
      );
      const command = launchCommand({
        binary,
        home: folder,
        permissionMode: options.permissionMode ?? 'skip',
        ...(options.dangerousRmWaiver === undefined ? {} : { dangerousRmWaiver: options.dangerousRmWaiver }),
        conversation: { kind: 'new', id: 'c-1' },
      });
      const child = Bun.spawn([...command], {
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...parent },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const out = await new Response(child.stdout).text();
      await child.exited;
      return Object.fromEntries(
        out
          .trim()
          .split('\n')
          .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };

  it('should remove CLAUDE_CODE_CHILD_SESSION even when the parent environment has it, and set only the survey switch', async () => {
    const seen = await run({ CLAUDE_CODE_CHILD_SESSION: '1' }, {});
    should(seen.CLAUDE_CODE_CHILD_SESSION).equal('unset');
    should(seen.CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY).equal('1');
    should(seen.CLAUDE_CODE_DISABLE_INLINE_SHELL_RM_PROMPT).equal('unset');
    should(seen.CLAUDE_CODE_DISABLE_MOUNTED_DRIVE_RM_PROMPT).equal('unset');
    should(seen.CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS).equal('unset');
  });

  it('should give the full waiver and both rm switches only with the setting on and bypass mode', async () => {
    const names = [
      'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS',
      'CLAUDE_CODE_DISABLE_INLINE_SHELL_RM_PROMPT',
      'CLAUDE_CODE_DISABLE_MOUNTED_DRIVE_RM_PROMPT',
    ] as const;
    const on = await run({}, { dangerousRmWaiver: true });
    for (const name of names) should(on[name]).equal('1');
    for (const options of [
      { dangerousRmWaiver: true, permissionMode: 'auto' as const },
      { dangerousRmWaiver: false },
      {},
      { permissionMode: 'auto' as const },
    ]) {
      const seen = await run({}, options);
      for (const name of names) should(seen[name]).equal('unset');
    }
  });
});

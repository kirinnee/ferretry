/**
 * The wrapper of a runtime that cannot launch (a harness plugin that gives no kit, or a kit missing a part) RUN FOR REAL
 * in `sh`: it says the refusal, never mentions a login, and exits 1, in both launch modes. The unit table
 * (`tests/unit/lib/account-materialise-missing-kit.test.ts`) proves every harness x missing part x store writes exactly
 * this script; this is the one place the script itself is run.
 */
import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderRuntimeWrapperScript } from '../../daemon/lib/wrappers.ts';

const ID = '00000000-0000-4000-8000-000000000001';

describe.each([
  ['claude', 'claude-code is not supported here'],
  ['codex', 'codex is not supported here'],
] as const)('a refused %s runtime launched in sh', (harness, refusal) => {
  for (const mode of ['interactive', 'auto']) {
    it(`should exit 1 with the refusal and no word about a login when started ${mode}`, () => {
      const name = `${harness}-refused`;
      const directory = mkdtempSync(join(tmpdir(), 'fy-wrapper-refusal-'));
      try {
        const wrapper = join(directory, 'wrapper');
        writeFileSync(
          wrapper,
          renderRuntimeWrapperScript({
            name,
            id: ID,
            harness,
            kit: undefined,
            configDirectory: '$HOME/home',
            env: {},
            args: [],
            fyCommand: 'fy',
            refusal,
          }),
        );
        const run = Bun.spawnSync(['sh', wrapper], {
          env: { PATH: '/usr/bin:/bin', HOME: directory, FY_SESSION_MODE: mode },
        });
        const said = run.stderr.toString() + run.stdout.toString();
        expect(run.exitCode).toBe(1);
        expect(said).toContain(`${name} cannot start: ${refusal}`);
        expect(said).not.toContain('login');
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }
});

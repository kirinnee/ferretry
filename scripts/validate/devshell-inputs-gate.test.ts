import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

// The gate evaluates real Nix shells (seconds each), so its cases are split over two test files: none passes the 30 s a test file may take.
const gate = join(import.meta.dir, 'devshell-inputs.sh');
// A case that evaluates a flake is a few seconds of Nix, not a unit of work for bun's default 5 s.
const EVALUATION_MS = 120_000;

describe('scripts/validate/devshell-inputs.sh', () => {
  test(
    'this checkout passes: its input list is complete for every system',
    () => {
      const result = Bun.spawnSync(['bash', gate]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toContain('x86_64-linux');
    },
    EVALUATION_MS,
  );
});

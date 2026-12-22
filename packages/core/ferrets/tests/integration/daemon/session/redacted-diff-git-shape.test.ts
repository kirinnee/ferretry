import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RECORDED_GIT_DIFFS } from '../../../support/daemon/redacted-diff-git-output.ts';

/**
 * `tests/unit/daemon/session/filesystem/redacted-diff.test.ts` masks the diffs real git prints, but reads them from a record
 * instead of starting git. This is the other half: real git, over the same pairs of files, must still print exactly what the
 * record says, so the unit proof never rests on a shape git no longer prints.
 */
test('every recorded git diff is what the real git prints for that pair of files today', () => {
  expect(RECORDED_GIT_DIFFS.length).toBeGreaterThan(0);
  const dir = mkdtempSync(join(tmpdir(), 'fdr-record-'));
  try {
    for (const { before, after, raw } of RECORDED_GIT_DIFFS) {
      writeFileSync(join(dir, 'a'), before);
      writeFileSync(join(dir, 'b'), after);
      const printed = Bun.spawnSync(['git', 'diff', '--no-index', 'a', 'b'], { cwd: dir }).stdout.toString();
      expect(printed === raw).toBe(true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { createHash } from 'node:crypto';
import type { SkillFile, ToolInstallApproval, ToolPackage } from '../../contract/index.ts';

/** Stable across object key and skill file order, but changes with any package fact or skill byte. No secret values exist here. */
export const installApproval = (pkg: ToolPackage, skill: readonly SkillFile[]): ToolInstallApproval => ({
  packageHash: createHash('sha256')
    .update(
      JSON.stringify({ package: pkg, skill: skill.toSorted((a, b) => a.path.localeCompare(b.path)) }, (_key, value) =>
        value !== null && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value)
                .filter(([, field]) => field !== undefined)
                .sort(([a], [b]) => a.localeCompare(b)),
            )
          : value,
      ),
    )
    .digest('hex'),
});

/**
 * `fy check` runs the breaking gate for commands, flags and routes (`surface.ts`) from here. The program's surface is read from the
 * registry `fy` is built with (`packages/cli/src/generated/commands.ts`, written by `scripts/local/gen.sh`), so it is loaded only when
 * the check RUNS: a checkout that has not generated it yet says so in one sentence instead of failing every other check.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Check, Finding } from '../gen/lib/check.ts';
import { gitIn } from './settings-files.ts';

const CHECK = 'surface';

export const check: Check = {
  name: CHECK,
  summary:
    'no verb, flag or route goes without a line in config/surface-removed.tsv naming the new command (the base is that of the change)',
  async run(ctx) {
    if (!existsSync(join(ctx.root, 'packages/cli/src/generated/commands.ts')))
      return [
        {
          check: CHECK,
          where: 'packages/cli/src/generated/commands.ts',
          message: 'is not generated in this checkout, so the surface cannot be read: run ./scripts/local/gen.sh',
        },
      ];
    const surface = await import('./surface.ts');
    const git = gitIn(ctx.root);
    const named = ctx.base ?? (process.env.FY_CHECK_BASE || undefined);
    const against = surface.baseListOf(git, named);
    const { table, rows } = surface.currentSurface(surface.routesOfSnapshot(ctx.root));
    const lines = surface.judge(
      surface.readBase(ctx.root),
      rows,
      surface.readRemoved(ctx.root),
      table,
      surface.sourcesHold(git),
      against.rows,
    );
    const found: Finding[] = lines.map(message => ({ check: CHECK, where: surface.BASE_LIST, message }));
    if (against.problem !== undefined) found.push({ check: CHECK, where: surface.BASE_LIST, message: against.problem });
    return found;
  },
};

import type { PluginClient } from '@ferretry/kernel/manifest';
import { formatTaskRef } from '../../contract/index.ts';
import { type WorkUnitsReport, WorkUnitsReportSchema } from '../../contract/work-units.ts';
import type { BoardOutput } from './ports.ts';

const ref = (id: string): string => formatTaskRef({ id });

/**
 * The units in words, one block each: the unit, its tasks in build order and why they are one. A unit of one task says nothing
 * more. Every id is a reference a person can click.
 */
export function unitLines(report: WorkUnitsReport): readonly string[] {
  const notice =
    (report.unreadable?.length ?? 0) === 0
      ? []
      : [`warning: quarantined tasks ${(report.unreadable ?? []).map(ref).join(', ')} were left out of these units`];
  if (report.units.length === 0) return [...notice, 'no work units: no task is ready or running'];
  return [
    ...notice,
    ...report.units.flatMap(unit => [
      `${unit.id}: ${unit.tasks.map(ref).join(' -> ')}`,
      ...unit.links.map(link =>
        link.kind === 'file'
          ? `  ${ref(link.tasks[0])} and ${ref(link.tasks[1])} both claim ${link.path}`
          : `  ${ref(link.task)} waits for ${ref(link.on)}`,
      ),
      ...(unit.cycle.length === 0
        ? []
        : [`  waits go in a circle through ${unit.cycle.map(ref).join(', ')}: they cannot be built in order`]),
    ]),
  ];
}

/** `fy board units`: the tasks one agent builds on one branch. A reading: nothing is started or changed. */
export async function boardUnits(
  client: Pick<PluginClient, 'call'>,
  output: BoardOutput,
  options: { readonly json: boolean },
): Promise<void> {
  const report = WorkUnitsReportSchema.parse(await client.call<unknown>('GET /v1/board/work/units', {}));
  if (options.json) output.success(JSON.stringify(report, null, 2));
  else for (const line of unitLines(report)) output.success(line);
}

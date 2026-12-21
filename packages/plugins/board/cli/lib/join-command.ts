import type { PluginClient } from '@ferretry/kernel/manifest';
import { formatTaskRef } from '../../contract/index.ts';
import { type WorkJoinReport, WorkJoinReportSchema } from '../../contract/work-join.ts';
import { requireTaskRef } from './board-request.ts';
import { refuse } from './errors.ts';
import type { BoardOutput } from './ports.ts';

const ref = (id: string): string => formatTaskRef({ id });

/** Every part of the impact is visible before any applying act, including refusals and both directions of waits. */
export function joinLines(report: WorkJoinReport): readonly string[] {
  if (report.refused.length > 0)
    return report.refused.map(
      item => `${ref(item.task)}: ${item.reason}${item.message === undefined ? '' : `; ${item.message}`}`,
    );
  return [
    `Join preview for ${ref(report.intent)} (changes nothing; apply needs the ${report.approval}'s yes)`,
    ...report.units.map(
      unit =>
        `  unit ${unit.id}: ${unit.tasks.map(ref).join(' -> ')}${unit.cycle.length === 0 ? '' : `; dependency loop: ${unit.cycle.map(ref).join(', ')}`}`,
    ),
    ...report.invalidations.map(
      item =>
        `  invalidates ${ref(item.task)} in ${item.unit} by ${ref(item.by)} (${item.source}): ${item.reason}${item.running ? '; running: owner yes required' : ''}`,
    ),
    ...report.waits.map(
      wait =>
        `  ${ref(wait.task)} waits on ${ref(wait.on)}${wait.machineId === undefined ? '' : ` on ${wait.machineId}`} (${wait.reason}${wait.dangling === true ? ', dangling: it can never be freed' : ''})`,
    ),
    ...report.clashes.map(clash => `  clash: ${ref(clash.task)} ${clash.ours} / ${ref(clash.on)} ${clash.theirs}`),
    ...report.trains.map(
      move => `  train ${move.pr}: ${move.before ?? 'none'} -> ${move.after ?? 'none'} (${move.url})`,
    ),
  ];
}

export async function boardJoin(
  client: Pick<PluginClient, 'call'>,
  output: BoardOutput,
  id: string,
  options: { readonly json: boolean; readonly replaces?: string | undefined; readonly reason?: string | undefined },
): Promise<number> {
  const task = requireTaskRef(id);
  const victims = options.replaces?.split(',').map(value => requireTaskRef(value.trim())) ?? [];
  if (options.reason !== undefined && options.reason.trim() === '') refuse('a replacement reason must not be empty');
  const report = WorkJoinReportSchema.parse(
    await client.call<unknown>('GET /v1/board/work/join/:taskId', {
      params: { taskId: task.id },
      query: {
        ...(victims.length === 0 ? {} : { replaces: victims.map(victim => victim.id).join(',') }),
        ...(options.reason === undefined ? {} : { reason: options.reason }),
      },
    }),
  );
  if (options.json) output.success(JSON.stringify(report, null, 2));
  else for (const line of joinLines(report)) output.success(line);
  return report.refused.length === 0 ? 0 : 1;
}

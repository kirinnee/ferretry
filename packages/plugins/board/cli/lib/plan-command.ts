import type { PluginClient } from '@ferretry/kernel/manifest';
import { type WorkPlanReport, WorkPlanReportSchema, formatTaskRef } from '../../contract/index.ts';
import type { BoardOutput } from './ports.ts';

const ref = (id: string): string => formatTaskRef({ id });

/**
 * The plan in words, one line per fact, for every list the report carries: what would start, what would pause, what waits, what
 * the next tick fails, stalls or resumes, what it keeps and what it refuses. Every id is a reference a person can click.
 */
export function planLines(report: WorkPlanReport): readonly string[] {
  if (report.plan === null) return [`no plan: ${report.problem ?? 'the board could not be read'}`];
  const { plan } = report;
  const lines = [
    ...plan.assign.map(each => `would start ${ref(each.card)} with a ${each.to}`),
    ...plan.preempt.map(each => `would pause ${ref(each.pause)} for ${ref(each.for)}`),
    ...plan.stalled.map(each => `${ref(each.card)} waits: ${each.why}`),
    ...plan.failed.map(each => `${ref(each.card)} failed: ${each.why}`),
    ...report.failed.map(id => `would fail ${ref(id)}: deadline passed`),
    ...report.stalled.map(id => `would stall ${ref(id)}`),
    ...report.resumed.map(id => `would resume ${ref(id)}`),
    ...report.refused.map(each => `${ref(each.task)} refused: ${each.why}`),
  ];
  return [
    ...(report.spendUnread === true
      ? ["spend unknown: today's spend could not be read, so the plan has no spend limit applied"]
      : []),
    ...report.closed.map(each => `project ${each.project} was left alone: ${each.why}`),
    ...report.kept.map(id => `${ref(id)} stays stalled: spend unknown`),
    ...(lines.length === 0 && report.kept.length === 0 ? ['nothing to start, nothing waiting'] : lines),
  ];
}

/** `fy board plan`: what the scheduler would do now. A reading: nothing is started or changed. */
export async function boardPlan(
  client: Pick<PluginClient, 'call'>,
  output: BoardOutput,
  options: { readonly json: boolean },
): Promise<void> {
  const report = WorkPlanReportSchema.parse(await client.call<unknown>('GET /v1/board/work/plan', {}));
  if (options.json) output.success(JSON.stringify(report, null, 2));
  else for (const line of planLines(report)) output.success(line);
}

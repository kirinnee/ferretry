import type { PluginClient } from '@ferretry/kernel/manifest';
import { type WorkPlanReport, WorkPlanReportSchema, formatTaskRef } from '../../contract/index.ts';
import type { BoardOutput } from './ports.ts';

const ref = (id: string): string => formatTaskRef({ id });

/** Why a task stands where it does in the order: how many unfinished tasks wait behind it, directly or through others. */
const freesWords = (frees: number | undefined): string =>
  frees === undefined ? '' : ` (frees ${frees} task${frees === 1 ? '' : 's'})`;

/** What the capacity plan says: what would start, pause or wait, and what it fails. Nothing when the board could not be planned. */
const planOnly = (plan: NonNullable<WorkPlanReport['plan']>): readonly string[] => [
  ...plan.assign.map(each => `would start ${ref(each.card)} with a ${each.to}${freesWords(each.frees)}`),
  ...plan.preempt.map(each => `would pause ${ref(each.pause)} for ${ref(each.for)}`),
  ...plan.stalled.map(each => `${ref(each.card)} waits: ${each.why}`),
  ...plan.failed.map(each => `${ref(each.card)} failed: ${each.why}`),
];

/**
 * The plan in words, one line per fact, for every list the report carries: what would start, what would pause, what waits, what
 * the next tick fails, stalls or resumes, what it keeps and what it refuses. Every id is a reference a person can click. The lists
 * stand on their own: a board whose capacity could not be read still shows what the deadline sweep fails or refuses, and the
 * capacity problem is said alongside them.
 */
export function planLines(report: WorkPlanReport): readonly string[] {
  const { plan } = report;
  const lines = [
    ...(plan === null ? [] : planOnly(plan)),
    ...report.continues.map(each => `would continue ${ref(each.task)} with ${each.ferret} (its unit's agent)`),
    ...report.failed.map(id => `would fail ${ref(id)}: deadline passed`),
    ...report.intents.map(each => `would commit the ${each.kind} of ${ref(each.task)}`),
    ...report.stalled.map(id => `would stall ${ref(id)}`),
    ...report.resumed.map(id => `would resume ${ref(id)}`),
    ...report.refused.map(each => `${ref(each.task)} refused: ${each.why}`),
    ...report.kept.map(id => `${ref(id)} stays stalled: spend unknown`),
  ];
  return [
    `dispatch: ${report.dispatchMode}${report.dispatchMode === 'off' ? ' (set work.dispatch: on in board.yaml to start, stop and order ferrets; this is what the scheduler would do)' : ''}`,
    ...(plan === null
      ? [`no plan: ${report.problem ?? 'the board could not be read'}`]
      : report.problem === undefined
        ? []
        : [`problem: ${report.problem}`]),
    ...(report.spendUnread === true
      ? ["spend unknown: today's spend could not be read, so the plan has no spend limit applied"]
      : []),
    ...(report.noPrice === undefined
      ? []
      : [
          `limit unchecked: ${String(report.noPrice.count)} ferret${report.noPrice.count === 1 ? ' has' : 's have'} no known price, so nothing starts by itself under a spend limit until you say "Go on for today" on the agenda`,
        ]),
    ...report.closed.map(each => `project ${each.project} was left alone: ${each.why}`),
    ...(lines.length === 0 && plan !== null ? ['nothing to start, nothing waiting'] : lines),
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

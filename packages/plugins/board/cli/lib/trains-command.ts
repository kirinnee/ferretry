import type { PluginClient } from '@ferretry/kernel/manifest';
import { formatTaskRef } from '../../contract/index.ts';
import {
  type WorkTrainBecause,
  type WorkTrainHeld,
  type WorkTrainsReport,
  WorkTrainsReportSchema,
} from '../../contract/work-trains.ts';
import type { BoardOutput } from './ports.ts';

const ref = (id: string): string => formatTaskRef({ id });

const becauseWords = (because: WorkTrainBecause): string => {
  switch (because.kind) {
    case 'waits':
      return `it waits for ${because.on}`;
    case 'stacked':
      return `it is stacked on ${because.on}, which rides later`;
    case 'clash':
      return `it and ${because.with} both claim ${because.path}`;
    case 'full':
      return `it holds ${because.used} of ${because.cap} pull requests already`;
  }
};

const heldWords = (why: WorkTrainHeld): string => {
  switch (why.kind) {
    case 'building':
      return `not ready to merge yet: ${why.tasks.map(ref).join(', ')}`;
    case 'open-wait':
      return `${ref(why.task)} waits for ${ref(why.on)}, and merging cannot free that wait`;
    case 'behind':
      return `it waits for ${why.on}, which is held`;
    case 'cycle':
      return `waits go in a circle through ${why.tasks.map(ref).join(', ')}`;
    case 'oversize':
      return `unit over the size cap (${String(why.size)} pull requests, cap ${String(why.cap)}): split it`;
  }
};

/** The trains in words, one block each: the groups in merge order and, for each, why it did not ride an earlier train. Then the held groups. */
export function trainLines(report: WorkTrainsReport): readonly string[] {
  if (report.trains.length === 0 && report.held.length === 0) return ['no trains: no task is ready to merge'];
  return [
    ...report.trains.flatMap(train => [
      `${train.id} (${String(train.prs.length)} of ${String(report.cap)} pull requests): ${train.groups.map(group => group.group).join(', ')}`,
      ...train.groups.flatMap(group =>
        group.passed.map(
          passed => `  ${group.group} not on train-${String(passed.train)}: ${becauseWords(passed.because)}`,
        ),
      ),
    ]),
    ...report.held.map(group => `held ${group.group} (${group.tasks.map(ref).join(' -> ')}): ${heldWords(group.why)}`),
  ];
}

/** `fy board trains`: which ready groups merge together, in what order. A reading: nothing is started or changed. */
export async function boardTrains(
  client: Pick<PluginClient, 'call'>,
  output: BoardOutput,
  options: { readonly json: boolean },
): Promise<void> {
  const report = WorkTrainsReportSchema.parse(await client.call<unknown>('GET /v1/board/work/trains', {}));
  if (options.json) output.success(JSON.stringify(report, null, 2));
  else for (const line of trainLines(report)) output.success(line);
}

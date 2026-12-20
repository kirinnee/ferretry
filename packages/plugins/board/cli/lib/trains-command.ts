import type { PluginClient } from '@ferretry/kernel/manifest';
import { formatTaskRef } from '../../contract/index.ts';
import {
  type WorkTrainBecause,
  type WorkTrainHeld,
  type WorkTrainRepoWait,
  type WorkTrainWait,
  type WorkTrainsReport,
  WorkTrainsReportSchema,
} from '../../contract/work-trains.ts';
import type { BoardOutput } from './ports.ts';

const ref = (id: string): string => formatTaskRef({ id });

const waitWords = (wait: WorkTrainWait): string => `${ref(wait.task)} waits on ${ref(wait.on)} (until ${wait.until})`;
const repoWords = (wait: WorkTrainRepoWait): string => `${ref(wait.task)}: merge ${wait.first} first`;
const gateWords = (waits: readonly WorkTrainWait[], repoWaits: readonly WorkTrainRepoWait[]): string =>
  [...waits.map(waitWords), ...repoWaits.map(repoWords)].join('; ');

const becauseWords = (because: WorkTrainBecause): string => {
  switch (because.kind) {
    case 'waits':
      return `the merge gate still holds it: ${gateWords(because.waits, because.repoWaits)}`;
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
    case 'waits':
      return `the merge gate holds it: ${gateWords(why.waits, why.repoWaits)}`;
    case 'oversize':
      return `unit over the size cap (${String(why.size)} pull requests, cap ${String(why.cap)}): split it`;
  }
};

/** The trains in words, one block each: the PRs in merge order and, for each, why it did not ride an earlier train. Then the held PRs. */
export function trainLines(report: WorkTrainsReport): readonly string[] {
  if (report.unreadable.length > 0)
    return [
      `refused: the board has tasks it cannot read (${report.unreadable.map(ref).join(', ')}), and any of them might link a PR: no train is offered`,
    ];
  if (report.trains.length === 0 && report.held.length === 0) return ['no trains: no pull request is ready to merge'];
  return [
    ...report.trains.flatMap(train => [
      `${train.id} (${String(train.prs.length)} of ${String(report.cap)} pull requests): ${train.prs.map(pr => pr.pr).join(', ')}`,
      ...train.prs.flatMap(pr =>
        pr.passed.map(passed => `  ${pr.pr} not on train-${String(passed.train)}: ${becauseWords(passed.because)}`),
      ),
    ]),
    ...report.held.map(pr => `held ${pr.pr} (${pr.tasks.map(ref).join(' -> ')}): ${heldWords(pr.why)}`),
  ];
}

/** `fy board trains`: which ready pull requests merge together, in what order. A reading: nothing is started or changed. */
export async function boardTrains(
  client: Pick<PluginClient, 'call'>,
  output: BoardOutput,
  options: { readonly json: boolean },
): Promise<void> {
  const report = WorkTrainsReportSchema.parse(await client.call<unknown>('GET /v1/board/work/trains', {}));
  if (options.json) output.success(JSON.stringify(report, null, 2));
  else for (const line of trainLines(report)) output.success(line);
}

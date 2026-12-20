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
      return `it holds ${because.used} of ${because.cap} tasks already`;
  }
};

const heldWords = (why: WorkTrainHeld): string => {
  switch (why.kind) {
    case 'building':
      return `not ready to merge yet: ${why.tasks.map(ref).join(', ')}`;
    case 'open-wait':
      return `${ref(why.task)} waits for ${ref(why.on)}, which is in no unit that rides and has not finished`;
    case 'behind':
      return `it waits for ${why.on}, which is held`;
    case 'cycle':
      return `waits go in a circle through ${why.tasks.map(ref).join(', ')}`;
  }
};

/** The trains in words, one block each: the units in merge order and, for each, why it did not ride an earlier train. Then the held units. */
export function trainLines(report: WorkTrainsReport): readonly string[] {
  if (report.trains.length === 0 && report.held.length === 0) return ['no trains: no unit is ready or running'];
  return [
    ...report.trains.flatMap(train => [
      `${train.id} (${train.tasks.length} of ${report.cap} tasks): ${train.units.map(unit => unit.unit).join(', ')}`,
      ...train.units.flatMap(unit =>
        unit.passed.map(passed => `  ${unit.unit} not on train-${passed.train}: ${becauseWords(passed.because)}`),
      ),
    ]),
    ...report.held.map(unit => `held ${unit.unit} (${unit.tasks.map(ref).join(' -> ')}): ${heldWords(unit.why)}`),
  ];
}

/** `fy board trains`: which ready units merge together, in what order. A reading: nothing is started or changed. */
export async function boardTrains(
  client: Pick<PluginClient, 'call'>,
  output: BoardOutput,
  options: { readonly json: boolean },
): Promise<void> {
  const report = WorkTrainsReportSchema.parse(await client.call<unknown>('GET /v1/board/work/trains', {}));
  if (options.json) output.success(JSON.stringify(report, null, 2));
  else for (const line of trainLines(report)) output.success(line);
}

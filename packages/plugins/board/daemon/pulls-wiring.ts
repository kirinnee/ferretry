/** The look at the pull requests (`lib/pulls/`) and a lead's word for a merge (`lib/work/on-merge.ts`), over the board's ports. */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import { type BoardConfig, DEFAULT_PULL_TIMES, type PullsFile } from '../contract/index.ts';
import { PullsStore } from './adapters/store/pulls.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import { type BoardDiagnostics, type BoardStore, type HelperDirectory, nudgeTarget } from './lib/board/index.ts';
import { PullLooks } from './lib/pulls/looks.ts';
import type { PullNotices } from './lib/pulls/types.ts';
import { OnMergeService } from './lib/work/on-merge.ts';
import type { WorkHost, WorkPorts, WorkService } from './lib/work/stage-service.ts';

export interface PullsNeeds {
  readonly kernel: Pick<KernelPorts, 'state'>;
  readonly file: StateFileDef<string, PullsFile>;
  readonly config: () => BoardConfig | undefined;
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>;
  readonly helpers: HelperDirectory;
  readonly store: Pick<BoardStore, 'many'>;
  readonly clock: { now(): string };
  readonly work: WorkService;
  readonly workPorts: WorkPorts;
  readonly host: WorkHost;
  readonly notices: PullNotices;
  readonly diagnostics: BoardDiagnostics;
}

export interface PullsWiring {
  readonly looks: PullLooks;
  readonly onMerge: OnMergeService;
}

export const pullsWiring = (needs: PullsNeeds): PullsWiring => {
  // As the watch itself reads the switch: a config that can not be read leaves it on.
  const watching = (): boolean => needs.config()?.github.watch ?? true;
  const onMerge = new OnMergeService(needs.workPorts, needs.host, needs.work, watching);
  return {
    onMerge,
    looks: new PullLooks({
      kept: new PullsStore(needs.kernel.state, needs.file, () => Date.parse(needs.clock.now())),
      notices: needs.notices,
      tasks: async ids => await needs.store.many(ids),
      carryOut: async task => await onMerge.carryOut(task),
      isGone: async ferret => {
        const read = await stoppedLead(needs.ferrets, ferret);
        return read !== 'running' && read.ended === 'gone';
      },
      spokenFor: async ferret => await nudgeTarget(needs.helpers, ferret),
      watching,
      times: () => needs.config()?.notices ?? DEFAULT_PULL_TIMES,
      now: needs.clock.now,
      diagnostics: needs.diagnostics,
    }),
  };
};

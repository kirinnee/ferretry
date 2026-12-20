/**
 * The topic grant's facts from the plugins that own them: Board (the task and its topic), Asks (the owner's word on the topic)
 * and Loops (the judge's pass). Each is optional: one that is off answers "nothing", which is no grant.
 */
import { type AsksApiV2, AskIdSchema } from '@ferretry/core-asks/contract/v2';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { LoopsApi } from '@ferretry/plugin-loops/contract';
import type { MergeGrantFacts } from './port.ts';

export interface MergeGrantSources {
  readonly board: () => Pick<BoardApi, 'card' | 'mergeGate'> | undefined;
  readonly asks: () => Pick<AsksApiV2, 'topicFields'> | undefined;
  readonly loops: () => Pick<LoopsApi, 'judgePassed'> | undefined;
}

export function mergeGrantFacts(sources: MergeGrantSources): MergeGrantFacts {
  return {
    gate: async pr => {
      const gate = await sources.board()?.mergeGate?.(pr);
      if (gate === undefined) return undefined;
      // A task of another machine cannot be read here: it counts as unreadable, never as absent.
      return {
        unit: gate.unit.filter(ref => ref.machineId === undefined).map(ref => ref.id),
        unreadable: gate.unreadable.length > 0 || gate.unit.some(ref => ref.machineId !== undefined),
      };
    },
    task: async id => {
      const view = await sources.board()?.card(id as never);
      if (view === undefined) return undefined;
      return {
        id: view.id,
        prs: view.links.prs.map(pr => pr.url),
        topic: view.effectiveTopic?.id,
        holders: [view.owner, ...(view.assignee === null ? [] : [view.assignee])],
        parent: view.parent === null || view.parent.machineId !== undefined ? undefined : view.parent.id,
      };
    },
    autonomy: async topic => {
      const id = AskIdSchema.safeParse(topic);
      return id.success ? (await sources.asks()?.topicFields?.(id.data))?.autonomy : undefined;
    },
    judgePassed: async (task, head) => (await sources.loops()?.judgePassed?.(task, head)) === true,
  };
}

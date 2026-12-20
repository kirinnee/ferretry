/** W3 owns every train decision. Its read sees this immutable, no-write store and the fixed snapshot clock. */
import type { JoinTrains } from './join.ts';
import { WorkTrainsRead } from './trains-read.ts';

export const joinTrainsOf: JoinTrains = async (board, at) => {
  const report = await new WorkTrainsRead({
    store: {
      read: async () => ({ cards: board.index.cards, quarantined: [] }),
      get: async id => board.index.get({ id }),
      many: async ids => ids.flatMap(id => board.index.get({ id }) ?? []),
      childrenOf: async ids => [
        ...new Map(ids.flatMap(id => board.index.children(id)).map(task => [task.id, task])).values(),
      ],
    },
    lanes: {
      laneSet: async project => board.laneSets.get(project) ?? null,
      repoOrder: async project => board.repoOrders.get(project) ?? [],
    },
    machineId: () => board.index.machineId,
    now: () => at,
  }).read();
  return {
    unreadable: [...board.unreadable, ...report.unreadable],
    positions: new Map(
      report.trains.flatMap(train => train.prs.map(pr => [pr.pr, { url: pr.url, train: train.id }] as const)),
    ),
  };
};

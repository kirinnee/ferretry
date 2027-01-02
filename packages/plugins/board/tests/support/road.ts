/** The real road (`daemon/lib/work/one-road.ts`) over a story and ferrets that are plain lists: what outlives a restart is in `kept`, so a second road over it is the program started again. */
import { type BoardDoor, boardDoor } from '../../daemon/board-door.ts';
import { leftOf, oneRoad, type Road, type RoadPorts, toldLineOf } from '../../daemon/lib/work/one-road.ts';

export interface RoadWorld {
  now: number;
  /** Those that run or may be started; any other cannot hear. */
  readonly hears: Set<string>;
  /** The leads of a ferret, nearest first: where a word that is not for the ferret itself begins, and what the Asks read. */
  readonly above: Record<string, readonly string[]>;
  /** Who hears news of a ferret's work when that is not the ferret itself; an entry with no ferret is nobody. */
  readonly hearer?: Record<string, string | undefined>;
  readonly names: Record<string, string>;
  readonly warned: string[];
}

export const roadRig = (world: RoadWorld) => {
  const kept: { task: string; text: string; at: number; key: string }[] = [];
  const sent: { to: string; text: string; key: string }[] = [];
  const notedAt: RoadPorts['notedAt'] = async (task, text, since) =>
    kept.find(each => each.task === task && each.text === text && each.at >= Date.parse(since))?.at;
  const start = (): Road => ({
    look: oneRoad({
      hears: async (ferret, beyond) => {
        const from = beyond ? world.above[ferret]?.[0] : ferret;
        if (from === undefined) return undefined;
        return world.hearer !== undefined && from in world.hearer ? world.hearer[from] : from;
      },
      nameOf: async ferret => world.names[ferret] ?? ferret,
      deaf: async ferret => !world.hears.has(ferret),
      notedAt,
      note: async (task, text, key) => void kept.push({ task, text, at: world.now, key }),
      readAt: async (_ferret, at) => at,
      tell: async (to, text, key) => {
        if (!world.hears.has(to)) return 'stopped';
        if (!sent.some(each => each.to === to && each.key === key)) sent.push({ to, text, key });
        return undefined;
      },
      now: () => world.now,
      warn: message => void world.warned.push(message),
    }),
    begun: async ({ task, what, since }) => {
      const { begins, ends } = toldLineOf(what);
      return kept.some(
        each =>
          each.task === task &&
          each.at >= Date.parse(since) &&
          (each.text === leftOf({ what }) || (each.text.startsWith(begins) && each.text.endsWith(ends))),
      );
    },
  });
  /** The one door over that road, and no Asks behind it: whoever raises something here gets an error. */
  const door = (): BoardDoor =>
    boardDoor({ asks: {} as never, above: async ferret => world.above[ferret] ?? [], road: start() });
  return { kept, sent, start, door };
};

/** How the day limit's one question meets the board's ports (`lib/work/day-limit.ts`), kept out of `wiring.ts`, which a feature does not grow. */
import { type ApplyingAnswer, type AsksApiV2, isOwner } from '@ferretry/core-asks/contract/v2';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { DayLimitAsks } from './adapters/day-limit-asks.ts';
import type { BoardDoor } from './board-door.ts';
import { spokenName } from './ferret-words.ts';
import type { FerretNames } from './lib/board/index.ts';
import { DayLimit } from './lib/work/day-limit.ts';
import type { ItemApplied } from './lib/work/no-review-service.ts';

export interface DayLimitNeeds {
  readonly kernel: Pick<KernelPorts, 'clock'>;
  readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'close'>;
  readonly door: Pick<BoardDoor, 'raise'>;
  readonly names: FerretNames;
  /** The IANA zone the owner's spend day is read in: the one Usage is asked in. */
  readonly zone: string;
  readonly kick: () => void;
  readonly warn: (message: string) => void;
}

export const dayLimitWiring = (needs: DayLimitNeeds) => {
  const limit = new DayLimit({
    items: new DayLimitAsks(needs.asks, needs.door, async ferret => await spokenName(needs.names, ferret)),
    today: () =>
      new Intl.DateTimeFormat('en-CA', { timeZone: needs.zone, dateStyle: 'short' }).format(needs.kernel.clock.nowMs()),
    nowMs: () => needs.kernel.clock.nowMs(),
    kick: needs.kick,
    warn: needs.warn,
  });
  return {
    goesOn: async (): Promise<boolean> => await limit.goesOn(),
    look: async (report: Parameters<DayLimit['look']>[0]): Promise<void> => await limit.look(report),
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<ItemApplied | undefined> =>
      limit.apply(
        entry,
        { effect: answer.answer.effect, choice: answer.answer.choice, byOwner: isOwner(answer.by) },
        committed,
      ),
  };
};
export type DayLimitWiring = ReturnType<typeof dayLimitWiring>;

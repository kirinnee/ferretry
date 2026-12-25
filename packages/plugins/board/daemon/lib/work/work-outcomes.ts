/**
 * WHAT THE LOOPS DAEMON TELLS THE BOARD ABOUT THE END OF A RUN (Work wiring): a watch window's end (`ProveService`) and a round run's
 * pass or trip (`RoundOutcomeService`). One object so the board's composition names ONE hook; the board port's `work` half is
 * built here, each operation answering a refusal as a sentence and anything else as a throw (the caller asks again).
 */
import type { Result } from '@ferretry/std';
import type { BoardApi, BoardRefusal, LoopResult, LoopResultHanded, TaskId } from '../../../contract/index.ts';
import { ProveService } from './prove-service.ts';
import { RoundOutcomeService } from './round-outcome-service.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';

/** Turns a throwing board write into the port's answer: a refusal is an answer, anything else is thrown on. */
export type Settle = <T>(work: () => Promise<T>) => Promise<Result<T, BoardRefusal>>;

type HandIn = (task: TaskId, result: LoopResult) => Promise<LoopResultHanded>;

export class WorkOutcomes {
  readonly prove: ProveService;
  readonly rounds: RoundOutcomeService;
  private handIn: HandIn | undefined;

  constructor(ports: WorkPorts, host: WorkHost) {
    this.prove = new ProveService(ports, host);
    this.rounds = new RoundOutcomeService(ports, host);
  }

  /** The result item exists once the board is wired: from then a loop's pass can be handed in. */
  onLoopResult(handIn: HandIn): void {
    this.handIn = handIn;
  }

  /** The board port's `work` half. */
  port(settle: Settle): NonNullable<BoardApi['work']> {
    return {
      windowEnded: async (watch, end) => await settle(async () => await this.prove.windowEnded(watch, end)),
      roundPassed: async (task, pass) => await settle(async () => await this.rounds.passed(task, pass)),
      roundTripped: async (task, trip) => await settle(async () => await this.rounds.tripped(task, trip)),
      // A hand-in that cannot be taken yet is thrown, not refused: the loop tells it again.
      loopResult: async (task, result) =>
        await settle(async () => {
          if (this.handIn === undefined) throw new Error('the result item is not ready yet');
          return await this.handIn(task, result);
        }),
    };
  }
}

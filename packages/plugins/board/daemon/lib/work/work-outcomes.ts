/**
 * WHAT THE LOOPS DAEMON TELLS THE BOARD ABOUT THE END OF A RUN (Work wiring): a watch window's end (`ProveService`) and a round run's
 * pass (`RoundOutcomeService`). One object so the board's composition names ONE hook; the board port's `work` half is
 * built here, each operation answering a refusal as a sentence and anything else as a throw (the caller asks again).
 */
import type { Result } from '@ferretry/std';
import type { BoardApi, BoardRefusal, TaskId } from '../../../contract/index.ts';
import { ProveService } from './prove-service.ts';
import { RoundOutcomeService } from './round-outcome-service.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';
import { nothingHeld } from './nothing-held.ts';

/** Turns a throwing board write into the port's answer: a refusal is an answer, anything else is thrown on. */
export type Settle = <T>(work: () => Promise<T>) => Promise<Result<T, BoardRefusal>>;

export class WorkOutcomes {
  readonly prove: ProveService;
  readonly rounds: RoundOutcomeService;

  constructor(
    private readonly ports: WorkPorts,
    host: WorkHost,
  ) {
    this.prove = new ProveService(ports);
    this.rounds = new RoundOutcomeService(ports, host);
  }

  /** Read whatever the switch of Loops says: the owner's word stands. A ferret's own "no" and a file that cannot be read are no word of theirs. */
  private async ownerSaidNoLoop(task: TaskId): Promise<string | undefined> {
    const kept = await this.ports.loops?.kept(task);
    return kept !== undefined && kept !== 'unreadable' && kept.loop === 'no' && kept.by === 'owner'
      ? (kept.words ?? '')
      : undefined;
  }

  /** The board port's `work` half. */
  port(settle: Settle): NonNullable<BoardApi['work']> {
    return {
      windowEnded: async (watch, end) => await settle(async () => await this.prove.windowEnded(watch, end)),
      roundPassed: async (task, pass) => await settle(async () => await this.rounds.passed(task, pass)),
      roundTripped: async task => await settle(async () => await Promise.reject(nothingHeld(task))),
      roundsRunning: async tasks => await this.rounds.running(tasks),
      ownerSaidNoLoop: async task => await this.ownerSaidNoLoop(task),
    };
  }
}

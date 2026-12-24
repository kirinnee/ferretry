/**
 * TELLING THE BOARD AND THE LEAD HOW A WINDOW ENDED (E14). A row in `window_ends` is written with the end of the watch; this
 * delivers it, each step recorded so a crash or a refused send repeats nothing:
 *
 * 1. the BOARD is told (`BoardApi.work.windowEnded`): it moves the watch task and, for a quiet covered window whose make
 *    parent's approved spec names this watch, proves it. The board's own sentence is kept (`board_reason`) and the board is
 *    never asked again for this end. A board that is off or throws is asked again on the next fire, for up to
 *    {@link BOARD_WAIT_MS}; after that the lead is told it could not be reached, so a proof is never silently lost;
 * 2. the LEAD is told, once (the send id names the task and the watch's generation), unless the lead made the stop himself.
 *
 * It holds no state and never decides whether a window proves: that is Part D's `canProve`, carried in the row, and the board's
 * own rules about the tasks.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import type { WindowEnd, WindowEnded } from '@ferretry/plugin-board/contract';
import { endMessage, endSendId, toldToBoard } from './window-end.ts';
import type { PendingEnd, WindowEndStore } from './window-end-store.ts';
import type { WakeSender } from './wake.ts';

const LIST_LIMIT = 100;
/** A row older than this is no longer offered: a lead told two days late is told nothing useful. */
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How long a board that cannot be reached is asked again before the lead is told it could not be. */
export const BOARD_WAIT_MS = 60 * 60 * 1000;

/** What the Board said. `refused` is a permanent answer (its sentence is the reason); `unsupported` is a board with no window verb. */
export type BoardTold =
  | { readonly kind: 'told'; readonly answer: WindowEnded }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'unsupported' };

export interface WindowBoard {
  /** Tells the board; THROWS when the board is not running or fails (the caller asks again). */
  tell(task: string, end: WindowEnd): Promise<BoardTold>;
}

export interface WindowEndsDeps {
  readonly store: WindowEndStore;
  readonly board: WindowBoard;
  readonly wake: WakeSender;
  readonly clock: Clock;
  /** How the Board says the task ended (`undefined`: not ended or cannot tell): a dropped or superseded task is told nothing more. */
  readonly taskEnd?: (task: string) => Promise<'dropped' | 'done' | 'superseded' | 'rests' | undefined>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

/** The board's answer as the lead reads it. */
const toldWords = (told: BoardTold): string => {
  switch (told.kind) {
    case 'told':
      return told.answer.reason;
    case 'refused':
      return `The board refused to move the tasks: ${told.reason}. Move them by hand if they should move.`;
    case 'unsupported':
      return 'The board cannot move tasks from a window end here. Move them by hand if they should move.';
  }
};

export class WindowEnds {
  constructor(private readonly deps: WindowEndsDeps) {}

  /** Delivers every end that is waiting. Never throws: what cannot be delivered stays and is tried at the next fire. */
  async deliver(): Promise<void> {
    const now = this.deps.clock.nowMs();
    const waiting = await this.deps.store.pending(LIST_LIMIT, now - RETRY_WINDOW_MS);
    for (const end of waiting) {
      try {
        await this.one(end, now);
      } catch (error) {
        this.deps.warn('a watch end could not be delivered', { task: end.task, error: String(error) });
      }
    }
  }

  private async one(end: PendingEnd, now: number): Promise<void> {
    let reason = end.boardReason;
    if (reason === null) {
      const told = await this.tell(end, now);
      if (told === undefined) return;
      reason = toldWords(told);
      await this.deps.store.told(end.task, end.generation, reason);
    }
    // A task dropped or superseded since the window ended is not worth a message (every message costs the lead a turn); a done one is.
    const over = end.notify ? await this.deps.taskEnd?.(end.task).catch(() => undefined) : undefined;
    if (end.notify && over !== 'dropped' && over !== 'superseded') {
      const sent = await this.deps.wake.send(
        end.lead as FerretId,
        endSendId(end.task, end.generation),
        endMessage(end.task, end.facts, reason),
      );
      if (!sent) return;
    }
    await this.deps.store.done(end.task, end.generation);
  }

  /** The board's answer, or `undefined` while it is out of reach and still worth asking (a throw is logged by the caller's next fire). */
  private async tell(end: PendingEnd, now: number): Promise<BoardTold | undefined> {
    try {
      return await this.deps.board.tell(end.task, toldToBoard(end.facts));
    } catch (error) {
      this.deps.warn('the board could not be told a watch window ended', { task: end.task, error: String(error) });
      if (now - end.endedAt < BOARD_WAIT_MS) return undefined;
      return { kind: 'refused', reason: 'the board could not be reached for an hour' };
    }
  }
}

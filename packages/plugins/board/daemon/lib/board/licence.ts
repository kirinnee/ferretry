/**
 * The board is opt-in (`opt-in.ts`): a ferret's task on a board that is off needs a live parent it holds on that
 * board, or the owner's Yes (`named`, judged here; `carried` when the task already rests on one), else it is
 * refused with what to do instead. Answers the approval a NEW task rests on, when that is what let it through;
 * nobody but a ferret is asked.
 */
import type { AskRef, BoardProjectId, Task } from '../../../contract/index.ts';
import type { BoardCaller } from './authority.ts';
import { BoardError } from './errors.ts';
import { approvalProblem, offBoardRefusal, taskLicence } from './opt-in.ts';
import type { BoardOptIn } from './ports.ts';

export async function requireLicence(
  optIn: BoardOptIn | undefined,
  live: (task: Task) => boolean,
  caller: BoardCaller,
  projectId: BoardProjectId,
  proof: {
    readonly parent: Task | undefined;
    readonly named?: string;
    readonly carried?: boolean;
    /** Every card, read only when a Yes is named (a Yes makes one task). */
    readonly cards: () => Promise<readonly Task[]>;
  },
): Promise<AskRef | undefined> {
  if (caller.kind !== 'ferret' || optIn === undefined) return undefined;
  // A switch that cannot be read is off (docs/board.md): the rule fails closed, never open.
  const boardOn = await optIn.isOn(projectId).catch(() => false);
  const named = boardOn ? undefined : proof.named;
  let problem: string | undefined;
  if (named !== undefined) {
    const item = await optIn.answered(caller.ferret, named).catch(() => undefined);
    const usedBy = (await proof.cards()).find(
      task => task.approval?.ferret === caller.ferret && task.approval.id === named,
    );
    problem = approvalProblem(named, item, caller.ferret, usedBy) ?? undefined;
  }
  const licence = taskLicence({
    boardOn,
    parent: proof.parent !== undefined && proof.parent.projectId === projectId && live(proof.parent),
    approved: proof.carried === true || (named !== undefined && problem === undefined),
  });
  if (licence === 'approval' && named !== undefined) return { ferret: caller.ferret, id: named };
  if (licence !== null) return undefined;
  const board = await optIn.nameOf(projectId).catch(() => projectId);
  throw new BoardError('forbidden', offBoardRefusal(board, problem, optIn.agendaOn?.() ?? true));
}

import type { FerretsApi, FerretStartedPayload, StartDecideInput } from '@ferretry/core-ferrets/contract';
import { ALLOW, type HookDecision } from '@ferretry/kernel/contract';
import type { TaskId } from '../../../contract/index.ts';
import type { FerretTasks } from './ferret-tasks.ts';
import type { BoardDiagnostics } from './ports.ts';

/** The labels of the ferrets the daemon starts for itself (today's `ordinaryFerret`): no task is made for them. */
const DAEMON_WORKER_LABELS: ReadonlySet<string> = new Set(['ferretry-learning', 'ferretry-guide-builder']);

/**
 * `start.decide`, AWAITED by Ferrets before any write or launch: a start that names a task asks the task's owner (here) first.
 * The task must be one this start may be handed (open, the caller's to hand down, no open blocking dependency); a refusal carries
 * the stage rules' own sentence and the start launches nothing. Board's own start and a relaunch name no task here, and a start
 * that names none is none of Board's business. With Board off nothing takes this hook, so nothing is checked.
 */
export async function admitNamedTask(
  tasks: Pick<FerretTasks, 'startOn'> & Partial<Pick<FerretTasks, 'newUnderRefusal'>>,
  input: Pick<StartDecideInput, 'card' | 'by' | 'parent'>,
  /** Whether the lead may hand work over at all (`ferret.work-rule`); absent, or no answer: it may. */
  rule?: { readonly handOver: (ferret: string) => Promise<string | undefined> },
): Promise<HookDecision> {
  // `fy new` with no task named, run by a lead whose own task is the owner's untriaged ask: that ask is triaged first, so no
  // helper is launched under it (its task would be the agent's by its own record and take the quick path round the rule).
  if (input.card === undefined && (input.by === 'ferret' || input.by === 'pack') && input.parent !== undefined) {
    const lead = input.parent;
    const reason =
      (await tasks.newUnderRefusal?.(lead).catch(() => undefined)) ??
      (await rule?.handOver(lead).catch(() => undefined));
    return reason === undefined ? ALLOW : { allow: false, reason };
  }
  if (input.card === undefined || input.by === 'board' || input.by === 'resume') return ALLOW;
  const handed = await tasks.startOn(input.parent, input.card as TaskId);
  return handed.delegation === undefined
    ? { allow: false, reason: handed.refusal ?? `task ${input.card} cannot be handed over` }
    : ALLOW;
}

/** What `ferret.started` needs of the world: the task rules, Ferrets (to stop a ferret), and where to say things. */
export interface FerretStartedPorts {
  readonly tasks: Pick<FerretTasks, 'startOn' | 'takeOver' | 'open'>;
  readonly ferrets: Pick<FerretsApi, 'stop'> & Partial<Pick<FerretsApi, 'get'>>;
  readonly diagnostics: BoardDiagnostics;
  readonly info: (message: string) => void;
  /** Says something to a ferret as the board (the sentence a ferret on his untriaged ask reads); absent: only logged. */
  readonly tell?: (ferret: string, message: string, key: string) => Promise<void>;
}

/** `ferret.started` (Ferrets): the post-launch bookkeeping of the started ferret's task (today's `SessionCards`). Never rejects. */
export async function ferretStartedTask(ports: FerretStartedPorts, started: FerretStartedPayload): Promise<void> {
  const { tasks, ferrets, diagnostics } = ports;
  // The board's own start assigned its task already; a daemon worker (a learning miner, a guide builder) is not work
  // on a board; and a seat of a round (`by: 'loop'`, no task named) works on the round's task, so it gets none of its own.
  // GAP: a warden's lineage is not in the payload, so a warden's helper is not told apart.
  if (started.by === 'loop' && started.card === undefined) return;
  if (started.by === 'board' || (started.label !== undefined && DAEMON_WORKER_LABELS.has(started.label))) return;
  try {
    if (started.card !== undefined) {
      // `--task`: the early judgement ran BEFORE the launch (`admitNamedTask`); it is re-judged here, once the record is
      // written, in the write that assigns the task, so a race lost in between stops the ferret with the reason.
      const stop = async (reason: string): Promise<void> => {
        diagnostics.warn(`stopping ${started.ferret}: ${reason}`);
        await ferrets.stop(started.ferret, 'now', reason);
      };
      const handed = await tasks.startOn(started.parent, started.card as TaskId, true, started.ferret);
      if (handed.delegation === undefined)
        return await stop(handed.refusal ?? `task ${started.card} cannot be handed over`);
      const taken = await tasks.takeOver(handed.delegation, started.ferret, stop);
      if (taken.opened?.triage !== undefined)
        await ports.tell?.(started.ferret, taken.opened.triage, `triage-${started.ferret}`).catch(() => undefined);
      return;
    }
    if (started.brief === undefined) return;
    // The owner's own start makes no task: the first message may be a question. The ferret triages what is work in it
    // (docs/board.md "Every wish gets its task"), and a task handed to a helper is still made here.
    if (started.by === 'owner' && started.parent === undefined) return;
    // The ferret's own title (`--name`) names its task before the brief's first words do; its callsign never does.
    const title = (await Promise.resolve(ferrets.get?.(started.ferret as never)).catch(() => undefined))?.title;
    const opened = await tasks.open({
      ferret: started.ferret,
      name: started.name,
      ...(title === undefined ? {} : { title }),
      brief: started.brief,
      parent: started.parent,
      ...(started.by === 'pack' ? { viaPack: true as const } : {}),
    });
    for (const note of opened.notes) ports.info(`${started.ferret}: ${note}`);
    if (opened.triage !== undefined)
      await ports.tell?.(started.ferret, opened.triage, `triage-${started.ferret}`).catch(() => undefined);
  } catch (error) {
    diagnostics.warn(`the task of ${started.ferret} could not be made: ${String(error)}`);
  }
}

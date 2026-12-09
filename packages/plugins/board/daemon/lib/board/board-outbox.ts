/**
 * The board's outbox (PLAN §4): the messages a write sends to ferrets are effects written in the SAME mutation as the
 * write, and delivered after it — leased to one drainer, completed when delivered, released (with a growing wait) when
 * the receiver threw. The effect id is the key the receiver dedupes on, so a crash, a lost lease or a second drain never
 * tells a ferret twice. Gate asks, and the watcher's and the sweep's nudges, are not on it yet (declared in docs/board.md).
 */
import type { BoardReopenAttachments, Task, TaskActionRequest, TaskActor, TaskId } from '../../../contract/index.ts';
import { type BoardCaller, effectiveAssignee } from './authority.ts';
import { doneEffectId, reopenEffectId } from './effect-ids.ts';
import { type LaneSets, taskCategory } from './graph.ts';
import type {
  BoardClock,
  BoardDiagnostics,
  BoardEffect,
  BoardStore,
  DoneNotifier,
  LeasedBoardEffect,
  ReopenNotifier,
} from './ports.ts';
import type { TaskOutcome } from './task-actions.ts';

const REOPEN_EFFECT = 'board.reopen';
const DONE_EFFECT = 'board.done';
/** Effects one drain leases. */
const BATCH = 25;
/** How long a leased effect is held before another drain may take it. */
const LEASE_MS = 60_000;
/** The first retry of a failed effect; it doubles per try up to {@link RETRY_MAX_MS}. */
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 15 * 60_000;

interface Payload {
  readonly id: TaskId;
  readonly seq: number;
  readonly from?: string;
  readonly to?: string;
  readonly reason?: string;
  readonly by: TaskActor | 'owner' | 'admin-token';
  readonly attachments?: BoardReopenAttachments;
}

export interface BoardOutboxPorts {
  readonly store: Pick<BoardStore, 'get' | 'claimEffects' | 'completeEffect' | 'releaseEffect'>;
  readonly reopen: ReopenNotifier;
  readonly done: DoneNotifier;
  readonly clock: BoardClock;
  readonly diagnostics: BoardDiagnostics;
}

export class BoardOutbox {
  constructor(
    private readonly ports: BoardOutboxPorts,
    private readonly laneSetsOf: (projects: readonly string[]) => Promise<LaneSets>,
  ) {}

  /**
   * The messages a write sends to ferrets: a task sent back with words is told to its ferret (unless the ferret doing it
   * is who sent it), and the owner's move into a closed lane from an open one tells its ferret it is done. Each effect's
   * id is the receiver's idempotency key (`board-reopen-<id>-<seq>`, `board-done-<id>-<seq>`).
   */
  async effectsOf(
    caller: BoardCaller,
    request: TaskActionRequest,
    before: Task,
    after: Task,
    outcome: TaskOutcome,
    actor: () => Promise<TaskActor>,
  ): Promise<readonly BoardEffect[]> {
    const seq = after.history.at(-1)?.seq ?? 0;
    const effects: BoardEffect[] = [];
    const reopened = outcome.reopened;
    if (reopened !== undefined && !(caller.kind === 'ferret' && caller.ferret === effectiveAssignee(after))) {
      effects.push({
        effectId: reopenEffectId(after.id, seq),
        kind: REOPEN_EFFECT,
        payload: { id: after.id, seq, ...reopened, by: await actor() },
      });
    }
    if (caller.kind === 'owner' && request.action === 'move') {
      const laneSets = await this.laneSetsOf([after.projectId]);
      if (taskCategory(after, laneSets) === 'closed' && taskCategory(before, laneSets) !== 'closed') {
        effects.push({
          effectId: doneEffectId([{ task: after.id, seq }]),
          kind: DONE_EFFECT,
          payload: { id: after.id, seq, by: caller.via === 'admin-token' ? 'admin-token' : 'owner' },
        });
      }
    }
    return effects;
  }

  /**
   * Delivers the effects that are due. Called on every sweep tick, and after a write that caused effects. Never throws:
   * what it could not do is reported and left for the next drain. Returns how many it delivered.
   *
   * `first` names the effects of the write that is waiting: only those are delivered before this returns, so a user's
   * act never waits on another card's retries. Any other due effect it leased is delivered in the background (its
   * result is the next drain's to report).
   */
  async drain(first?: ReadonlySet<string>): Promise<number> {
    const { store, diagnostics } = this.ports;
    const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));
    try {
      const claimed = await store.claimEffects(BATCH, LEASE_MS);
      const now = first === undefined ? claimed : claimed.filter(effect => first.has(effect.effectId));
      const later = first === undefined ? [] : claimed.filter(effect => !first.has(effect.effectId));
      const delivered = await this.deliverAll(now);
      if (later.length > 0) void this.deliverAll(later);
      return delivered;
    } catch (error) {
      diagnostics.warn(`could not drain the board outbox: ${said(error)}`);
      return 0;
    }
  }

  private async deliverAll(effects: readonly LeasedBoardEffect[]): Promise<number> {
    const { store, diagnostics } = this.ports;
    const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));
    let delivered = 0;
    for (const effect of effects) {
      try {
        await this.deliver(effect);
        await store.completeEffect(effect);
        delivered += 1;
      } catch (error) {
        diagnostics.warn(`could not deliver ${effect.effectId}: ${said(error)}`);
        const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, effect.token - 1));
        try {
          const released = await store.releaseEffect(effect, Date.parse(this.ports.clock.now()) + wait);
          // Said ONCE: a release moves an effect to dead only the one time its tries run out.
          if (released.dead)
            diagnostics.warn(
              `${effect.effectId} ran out of tries and is dead: the message it carried (${effect.kind}) will not be sent again`,
            );
        } catch (failure) {
          diagnostics.warn(`could not release ${effect.effectId}: ${said(failure)}`);
        }
      }
    }
    return delivered;
  }

  private async deliver(effect: LeasedBoardEffect): Promise<void> {
    const payload = effect.payload as Payload;
    // The task as it is now: a receiver names its ferrets from the holder at delivery time; the key stays the write's.
    const task = await this.ports.store.get(payload.id);
    if (task === undefined) return;
    if (effect.kind === REOPEN_EFFECT) {
      await this.ports.reopen.reopened({
        task,
        seq: payload.seq,
        from: payload.from ?? '',
        to: payload.to ?? '',
        reason: payload.reason ?? '',
        by: payload.by as TaskActor,
        ...(payload.attachments === undefined ? {} : { attachments: payload.attachments }),
      });
    } else if (effect.kind === DONE_EFFECT) {
      await this.ports.done.done([{ task, seq: payload.seq, by: payload.by as 'owner' | 'admin-token' }]);
    } else throw new Error(`an effect of an unknown kind: ${effect.kind}`);
  }
}

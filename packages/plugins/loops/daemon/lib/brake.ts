/**
 * THE BRAKE (§14 rule 4, meadow's HALT): `fy loop halt --all` writes ONE row in `loops.sqlite`; the start gate reads it before
 * anything else, so it needs no YAML parse and no config at all, and it stops every admit of every project at once. Only the
 * owner pulls or clears it. Running work is not killed here; nothing new starts.
 */
import { ApiError } from '@ferretry/kernel/contract';
import type { LoopHaltAnswer } from '../../contract/index.ts';
import type { Authority } from './authority.ts';
import { callerKey, type LoopCaller } from './caller.ts';
import type { LoopsStore } from './store.ts';

export class Brake {
  constructor(
    private readonly store: LoopsStore,
    private readonly authority: Authority,
    private readonly nowMs: () => number,
  ) {}

  async state(): Promise<LoopHaltAnswer> {
    const halt = await this.store.halt();
    return { halted: halt === undefined ? null : { at: halt.at, by: halt.by } };
  }

  async pull(caller: LoopCaller, requestId: string): Promise<LoopHaltAnswer> {
    await this.owner(caller);
    await this.store.write(
      { caller: callerKey(caller), requestId, payload: { halt: true } },
      [
        {
          sql: 'INSERT INTO halt (id, at, by) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at, by = excluded.by',
          params: [this.nowMs(), callerKey(caller)],
        },
      ],
      { entity: 'loop', id: 'halt' },
    );
    return await this.state();
  }

  async clear(caller: LoopCaller, requestId: string): Promise<LoopHaltAnswer> {
    await this.owner(caller);
    await this.store.write(
      { caller: callerKey(caller), requestId, payload: { halt: false } },
      [{ sql: 'DELETE FROM halt WHERE id = 1' }],
      { entity: 'loop', id: 'halt' },
    );
    return await this.state();
  }

  private async owner(caller: LoopCaller): Promise<void> {
    const verdict = await this.authority.may(caller, 'halt');
    if (!verdict.allowed) throw new ApiError(403, verdict.reason, 'forbidden');
  }
}

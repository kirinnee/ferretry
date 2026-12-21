import type { BoardApi } from '@ferretry/plugin-board/contract';
import { waitLive, type FerretWait } from '../lib/wait-list.ts';
import type { WardenSessionView } from '../lib/types.ts';
import type { WaitListSnapshot } from '../lib/wait-list-service.ts';
import type { StatePort } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { WARDEN_STATE } from '../../contract/state.ts';
import { StateMachineMembers } from './state-store.ts';

/** Use the existing episode namespace while refusing a malformed namespace instead of forgetting its receipts. */
export class StateWaitList {
  constructor(private readonly state: StatePort) {}
  async read(): Promise<unknown> {
    const read = await this.state.read(WARDEN_STATE);
    if (!read.ok) throw new Error(read.error.sentence);
    const namespaces = z.record(z.string(), z.unknown()).optional().parse(read.value?.machineNotices);
    const memory = namespaces?.['wait-list'];
    return memory === undefined ? {} : memory;
  }
  async write(memory: Readonly<Record<string, readonly string[]>>): Promise<void> {
    await new StateMachineMembers(this.state, 'wait-list').write(memory);
  }
}

/** Read only Board's public port. blockedBy is Board's judgement, including typed task blocks and overrides. */
export async function readWaitList(
  board: BoardApi | undefined,
  fleet: readonly WardenSessionView[],
): Promise<WaitListSnapshot | undefined> {
  if (board === undefined) return undefined;
  const live = new Set(fleet.filter(waitLive).map(ferret => ferret.config.id));
  const waits: FerretWait[] = [];
  for (const { card, target } of await board.cardWaits()) {
    if (!live.has(card.owner)) continue;
    for (const dependency of card.dependsOn) {
      const on = dependency.task;
      if (on.machineId !== undefined && on.machineId !== card.machineId) continue;
      if (dependency.since === undefined || dependency.freedAt !== undefined || dependency.override !== undefined)
        continue;
      if (!card.blockedBy.some(block => block.id === on.id && (block.machineId ?? card.machineId) === card.machineId))
        continue;
      if (
        target.id !== on.id ||
        target.machineId !== card.machineId ||
        !live.has(target.owner) ||
        target.owner === card.owner
      )
        continue;
      const since = Date.parse(dependency.since);
      if (!Number.isFinite(since)) continue;
      waits.push({
        key: JSON.stringify([
          card.machineId,
          card.id,
          card.owner,
          on.id,
          target.owner,
          dependency.until,
          dependency.freedBy,
          dependency.since,
        ]),
        from: card.owner,
        to: target.owner,
        card: card.id,
        on: target.id,
        since,
      });
    }
  }
  return { waits, fleet };
}

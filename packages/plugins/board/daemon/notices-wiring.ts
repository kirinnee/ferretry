/** The notices about pull requests (`lib/notices/`), over the board's ports: where they are kept, who hears them, and what became of a message. */
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PullNoticesFile } from '../contract/index.ts';
import { FerretsNames } from './adapters/ferrets.ts';
import type { ConversationMessages } from './adapters/messages.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import { PullNoticesStore } from './adapters/store/pull-notices.ts';
import {
  type BoardDiagnostics,
  type BoardStore,
  type FerretParents,
  type HelperDirectory,
  nudgeTarget,
} from './lib/board/index.ts';
import { ancestorsOf } from './lib/board/lineage.ts';
import { PullNoticesAsks } from './adapters/pull-notices-asks.ts';
import { Notices } from './lib/notices/service.ts';
import type { NoticeFate } from './lib/notices/way-up.ts';
import type { SerialRun } from './lib/projects/serial.ts';

export interface NoticesNeeds {
  readonly kernel: Pick<KernelPorts, 'state' | 'clock' | 'ids'>;
  readonly file: StateFileDef<string, PullNoticesFile>;
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>;
  readonly parents: FerretParents;
  readonly helpers: HelperDirectory;
  readonly store: Pick<BoardStore, 'many'>;
  readonly serial: SerialRun;
  readonly messages: Pick<ConversationMessages, 'send'>;
  readonly asks: ConstructorParameters<typeof PullNoticesAsks>[0];
  /** Minutes a ferret at rest has to take what it was told. */
  readonly takeWithin: () => number;
  readonly conversation: () => Pick<ConversationApi, 'sendRecord'> | undefined;
  readonly diagnostics: BoardDiagnostics;
}

type SendRow = Awaited<ReturnType<ConversationApi['sendRecord']>>;

/** Where a message is, by the Mailbox's own ledger. */
export const fateOfRow = (row: SendRow): NoticeFate => {
  if (row === undefined) return { kind: 'absent' };
  if (row.fate === 'delivered') return { kind: 'in', at: row.fateAt ?? row.acceptedAt };
  if (row.withdrawn === true || row.fate === 'cancelled' || row.fate === 'timed_out' || row.fate === 'unaccounted')
    return { kind: 'lost' };
  return { kind: 'waiting' };
};

export const noticesWiring = (needs: NoticesNeeds): Notices => {
  const { clock } = needs.kernel;
  const kept = new PullNoticesStore(needs.kernel.state, needs.file, () => clock.nowMs(), needs.diagnostics);
  const items = new PullNoticesAsks(needs.asks);
  /** Why the owner's item was last refused: said once, and tried again at each beat. */
  let refused: string | undefined;
  return new Notices({
    serial: needs.serial,
    read: async () => await kept.read(),
    keep: async file => await kept.keep(file),
    ownersOf: async tasks =>
      new Map(tasks.length === 0 ? [] : (await needs.store.many(tasks)).map(task => [task.id, task.owner])),
    lineage: async ferret => [ferret, ...(await ancestorsOf(ferret, needs.parents))],
    isOver: async ferret => {
      const read = await stoppedLead(needs.ferrets, ferret);
      return read !== 'running' && (read.ended === 'completed' || read.ended === 'gone');
    },
    spokenFor: async ferret => await nudgeTarget(needs.helpers, ferret),
    canSend: () => needs.conversation() !== undefined,
    send: async (ferret, message, sendId, task) =>
      await needs.messages.send(ferret, message, sendId, task === undefined ? undefined : { task, start: true }),
    fateOf: async (ferret, sendId) => {
      const id = FerretIdSchema.safeParse(ferret);
      if (!id.success) return { kind: 'lost' };
      return fateOfRow(await needs.conversation()?.sendRecord(id.data, sendId));
    },
    doing: async ferret => {
      const id = FerretIdSchema.safeParse(ferret);
      const record = id.success ? await needs.ferrets.get(id.data) : undefined;
      if (record === undefined) return { is: 'stopped', since: clock.now() as string };
      const is = record.state === 'idle' ? 'resting' : record.state === 'stopped' ? 'stopped' : 'working';
      return { is, since: record.stateAt };
    },
    nameOf: async ferret => await new FerretsNames(needs.ferrets).nameOf(ferret),
    limitMs: () => needs.takeWithin() * 60_000,
    item: async left => {
      try {
        await items.keep(left);
        refused = undefined;
      } catch (error) {
        const why = String(error);
        if (why !== refused) needs.diagnostics.warn(`the item about pull requests nobody took could not be kept: ${why}`);
        refused = why;
        return false;
      }
      return true;
    },
    mintSendId: () => `board-notice-${needs.kernel.ids.mint('notice')}`,
    now: () => clock.now() as string,
    bin: 'fy',
  });
};

/** The notices about pull requests (`lib/notices/`), over the board's ports: where they are kept, who hears them, and what became of a message. */
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PullNoticesFile } from '../contract/index.ts';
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
import { type NoticeFate, Notices } from './lib/notices/service.ts';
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
    mintSendId: () => `board-notice-${needs.kernel.ids.mint('notice')}`,
    now: () => clock.now() as string,
    bin: 'fy',
  });
};

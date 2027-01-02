/** The notices about pull requests (`lib/notices/`), over the board's ports: where they are kept, who hears them, and what became of a message. */
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PullNoticesFile } from '../contract/index.ts';
import { FerretsNames } from './adapters/ferrets.ts';
import type { ConversationMessages } from './adapters/messages.ts';
import { PullNoticesAsks } from './adapters/pull-notices-asks.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import { PullNoticesStore } from './adapters/store/pull-notices.ts';
import {
  type BoardDiagnostics,
  type BoardStore,
  type FerretParents,
  type HelperDirectory,
  hearerOf,
  nudgeTarget,
} from './lib/board/index.ts';
import { ancestorsOf } from './lib/board/lineage.ts';
import { type LeftPorts, leaveOnTasks } from './lib/notices/left-words.ts';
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
  /** What is left for the owner goes along the one road to its end: the task (`lib/notices/left-words.ts`). */
  readonly hand: LeftPorts['hand'];
  readonly look: LeftPorts['look'];
  readonly leave: LeftPorts['leave'];
  readonly over: LeftPorts['over'];
  /** Minutes a ferret at rest has to take what it was told. */
  readonly takeWithin: () => number;
  readonly conversation: () => Pick<ConversationApi, 'sendRecord'> | undefined;
  readonly diagnostics: BoardDiagnostics;
}

const LONG_AGO = new Date(0).toISOString();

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
  /** Why the owner's items were last refused: said once, and tried again at each beat. */
  let refused: string | undefined;
  /** What was last said of what is left for the owner, so that a beat that fails again says nothing twice. */
  let lastWarned: string | undefined;
  const asked = async <Answer>(work: () => Promise<Answer>): Promise<Answer | undefined> => {
    try {
      const answer = await work();
      refused = undefined;
      return answer;
    } catch (error) {
      const why = String(error);
      if (why !== refused) needs.diagnostics.warn(`the items about pull requests could not be kept: ${why}`);
      refused = why;
      return undefined;
    }
  };
  return new Notices({
    serial: needs.serial,
    read: async () => await kept.read(),
    keep: async file => await kept.keep(file),
    tasksOf: async ids =>
      new Map(
        ids.length === 0
          ? []
          : (await needs.store.many(ids)).map(({ id, title, owner, assignee }) => [
              id,
              { title, ferrets: [owner, assignee ?? []].flat() },
            ]),
      ),
    lineage: async ferret => [ferret, ...(await ancestorsOf(ferret, needs.parents))],
    isOver: async ferret => {
      const read = await stoppedLead(needs.ferrets, ferret);
      return read !== 'running' && (read.ended === 'completed' || read.ended === 'gone');
    },
    spokenFor: async ferret => await nudgeTarget(needs.helpers, ferret),
    hears: async ferret => {
      // Before all ferrets are read a missing ferret only looks as if it were gone.
      if ((await needs.ferrets.rosterComplete?.()) === false) throw new Error('not all ferrets could be read yet');
      return await hearerOf(needs.helpers, ferret);
    },
    canSend: () => needs.conversation() !== undefined,
    send: async (ferret, message, sendId, task) =>
      await needs.messages.send(
        ferret,
        message,
        sendId,
        task === undefined ? undefined : { task, start: true, exactly: true },
      ),
    fateOf: async (ferret, sendId) => {
      const id = FerretIdSchema.safeParse(ferret);
      if (!id.success) return { kind: 'lost' };
      return fateOfRow(await needs.conversation()?.sendRecord(id.data, sendId));
    },
    doing: async ferret => {
      const id = FerretIdSchema.safeParse(ferret);
      const record = id.success ? await needs.ferrets.get(id.data) : undefined;
      if (record === undefined) {
        // Right after a start, "not found" does not mean gone.
        if ((await needs.ferrets.rosterComplete?.()) !== true) throw new Error('not all ferrets could be read yet');
        return { is: 'stopped', since: LONG_AGO };
      }
      const is = record.state === 'idle' ? 'resting' : record.state === 'stopped' ? 'stopped' : 'working';
      return { is, since: record.stateAt };
    },
    nameOf: async ferret => await new FerretsNames(needs.ferrets).nameOf(ferret),
    limitMs: () => needs.takeWithin() * 60_000,
    namedBy: async (ferret, pulls) => await asked(async () => await items.namedBy(ferret, pulls)),
    items: async (wanted, isEarly) => {
      const through = await leaveOnTasks(wanted, isEarly, {
        hand: needs.hand,
        look: needs.look,
        over: needs.over,
        // The ferret was named by the rule already: no second step up at the send.
        tell: async (ferret, text, key) =>
          void (await needs.messages.send(ferret, text, key, undefined, { exactly: true })),
        leave: needs.leave,
        warn: message => {
          // Said once while it stays so: the next beat asks again.
          if (message !== lastWarned) needs.diagnostics.warn(message);
          lastWarned = message;
        },
      });
      if (through) lastWarned = undefined;
      return through;
    },
    mintSendId: () => `board-notice-${needs.kernel.ids.mint('notice')}`,
    now: () => clock.now() as string,
    bin: 'fy',
  });
};

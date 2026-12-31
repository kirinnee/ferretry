/**
 * What the owner decided about a plan, on its way to a ferret that may be stopped: the rule and the waiting lines (`lead-lines.ts`) and what is said
 * when nobody hears them.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import { type HeldLinesFile, type Task, type TaskId, unreadOf } from '../contract/index.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import { HeldLines } from './adapters/store/held-lines.ts';
import type { BoardDoor } from './board-door.ts';
import type { UnreadMarks } from './job-result-wiring.ts';
import type { BoardDiagnostics, BoardStore, FerretNames } from './lib/board/index.ts';
import type { SerialRun } from './lib/projects/serial.ts';
import { spokenName } from './ferret-words.ts';
import type { DesignStore } from './lib/work/design-ports.ts';
import { LeadLines } from './lib/work/lead-lines.ts';
import { isUnheardLine, lineWord } from './lib/work/line-word.ts';
import { type TellLead, tellLead } from './tell-lead.ts';

export interface LeadLinesNeeds {
  readonly kernel: Pick<KernelPorts, 'state'>;
  readonly file: StateFileDef<string, HeldLinesFile>;
  readonly asks: Parameters<typeof tellLead>[0];
  readonly door: Pick<BoardDoor, 'hand'>;
  readonly unread: Pick<UnreadMarks, 'put' | 'end'>;
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>;
  readonly store: Pick<BoardStore, 'get'>;
  readonly designs: Pick<DesignStore, 'rows'>;
  readonly names: FerretNames;
  readonly serial: SerialRun;
  readonly diagnostics: BoardDiagnostics;
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  /** Whether the task still waits on another one. */
  readonly waits: (task: Task) => Promise<boolean>;
  /** The live ferret that has the task, as its page says it. */
  readonly holder: (task: TaskId) => Promise<string | undefined>;
}

export interface LeadLinesWiring {
  readonly lines: Pick<LeadLines, 'judge'>;
  readonly tell: TellLead | undefined;
  readonly look: () => Promise<void>;
}

export const leadLinesWiring = (needs: LeadLinesNeeds): LeadLinesWiring => {
  const tell = tellLead(needs.asks);
  const lines = new LeadLines({
    serial: needs.serial,
    task: async id => await needs.store.get(id),
    lead: async ferret => await stoppedLead(needs.ferrets, ferret),
    designAnswered: async (task, version) => {
      const row = (await needs.designs.rows(task)).find(each => each.version === version);
      return row === undefined || row.state === 'waits' ? undefined : row.at;
    },
    waits: needs.waits,
    holder: needs.holder,
    held: new HeldLines(needs.kernel.state, needs.file, needs.diagnostics),
    tell: async (lead, line, sendId) => {
      if (tell === undefined) throw new Error('Asks cannot tell a ferret anything');
      await tell(lead, line, sendId);
    },
    note: needs.note,
    say: async (task, held, stop, kept) => {
      const word = lineWord(task, held, stop, {
        ferret: await spokenName(needs.names, task.owner),
        kept,
        put: async (line, toRead, key) => await needs.unread.put(task.id, line, toRead, key),
      });
      await needs.door.hand('lead-line', word);
      return word.key;
    },
    over: async id => {
      const task = await needs.store.get(id);
      if (task !== undefined && isUnheardLine(unreadOf(task)?.note)) await needs.unread.end(id, 'its ferret goes on');
    },
    warn: message => needs.diagnostics.warn(message),
  });
  return {
    lines,
    tell,
    look: async () => await lines.look().catch((error: unknown) => needs.diagnostics.warn(String(error))),
  };
};

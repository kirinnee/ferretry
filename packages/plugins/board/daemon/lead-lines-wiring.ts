/**
 * What the owner decided about a plan, on its way to a ferret that may be stopped: the rule and the waiting lines (`lead-lines.ts`), their one question on
 * the agenda, and the press on Start. That press is the owner's own act, so there, and only there, a line may start a ferret somebody stopped.
 */
import { type ApplyingAnswer, type AsksApiV2, isOwner } from '@ferretry/core-asks/contract/v2';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { formatTaskRef, type HeldLinesFile, type TaskId } from '../contract/index.ts';
import { LINE_LEAVE, LINE_START, LineAsks, parseLineEntry } from './adapters/line-asks.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import { HeldLines } from './adapters/store/held-lines.ts';
import { type BoardDiagnostics, type BoardStore, BoardUnavailableError } from './lib/board/index.ts';
import type { SerialRun } from './lib/projects/serial.ts';
import { LeadLines } from './lib/work/lead-lines.ts';
import type { RoundsQuestion } from './lib/work/rounds-choice.ts';
import { mayNot } from './rounds-answers.ts';
import type { SpecApplied } from './spec-wiring.ts';
import { type TellLead, tellLead } from './tell-lead.ts';
import { topicReader } from './topic-of.ts';

export interface LeadLinesNeeds {
  readonly kernel: Pick<KernelPorts, 'state' | 'clock'>;
  readonly file: StateFileDef<string, HeldLinesFile>;
  readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'close'> & Parameters<typeof tellLead>[0];
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes'>;
  readonly store: Pick<BoardStore, 'get'>;
  readonly machineId: () => string | undefined;
  readonly serial: SerialRun;
  readonly diagnostics: BoardDiagnostics;
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
}

export interface LeadLinesWiring {
  readonly lines: Pick<LeadLines, 'judge'>;
  readonly tell: TellLead | undefined;
  readonly look: () => Promise<void>;
  /** Whether a press on Start can count here. */
  readonly press: () => Promise<boolean>;
  /** Learns from each answer of a device whether Asks says what that device may do. */
  readonly heard: (answer: Pick<ApplyingAnswer, 'by' | 'mayStartFerrets'>) => Promise<void>;
  /** An answer to the question about a waiting line; `undefined` when it is another question. */
  readonly answer: (entry: string, answer: ApplyingAnswer, committed: boolean) => Promise<SpecApplied | undefined>;
  readonly startForRounds: (asked: RoundsQuestion, answer: string) => Promise<void>;
}

const refused = (words: string, kind: 'gone' | 'transient' | 'final'): SpecApplied => ({ refused: words, kind });
const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

export const leadLinesWiring = (needs: LeadLinesNeeds): LeadLinesWiring => {
  const held = new HeldLines(needs.kernel.state, needs.file, needs.diagnostics);
  const asks = new LineAsks(needs.asks);
  const tell = tellLead(needs.asks);
  const topicOf = topicReader(needs.store, needs.machineId);
  const send: TellLead = async (lead, line, sendId) => {
    if (tell === undefined) throw new Error('Asks cannot tell a ferret anything');
    await tell(lead, line, sendId);
  };
  const lines = new LeadLines({
    now: () => InstantSchema.parse(needs.kernel.clock.now()),
    serial: needs.serial,
    task: async id => await needs.store.get(id),
    lead: async ferret => await stoppedLead(needs.ferrets, ferret),
    held,
    tell: send,
    note: needs.note,
    ask: async (task, line, trouble) => {
      const topic = await topicOf(task);
      if (topic === null) throw new Error('it has no topic');
      return await asks.ask(task, line, topic, trouble, await held.devicesKnown());
    },
    close: async key => await asks.close(key),
    warn: message => needs.diagnostics.warn(message),
  });

  const answer: LeadLinesWiring['answer'] = async (entry, given, committed) => {
    const asked = parseLineEntry(entry);
    if (asked === undefined) return undefined;
    // A dismissal or a "Got it" picks nothing: the line still waits.
    if (given.answer.effect !== 'choose') return 'applied';
    if (!isOwner(given.by)) return refused('only the owner starts its ferret again', 'final');
    const said = given.answer.choice;
    if (said !== LINE_START && said !== LINE_LEAVE)
      return refused('that is not one of the answers this question offers', 'final');
    const no = said === LINE_START ? mayNot(given) : undefined;
    if (no !== undefined) return refused(no, 'final');
    const over = refused('the task has moved on since, so nothing was changed', 'gone');
    if (!committed) return (await lines.waits(asked.task, asked.version)) ? 'applied' : over;
    try {
      return (await lines.say(asked.task, asked.version, said, given.at, given.answerId)) === 'over' ? over : 'applied';
    } catch (error) {
      return refused(wordsOf(error), 'transient');
    }
  };

  return {
    lines,
    tell,
    look: async () => await lines.look().catch((error: unknown) => needs.diagnostics.warn(wordsOf(error))),
    press: async () => await held.devicesKnown(),
    heard: async ({ by, mayStartFerrets }) => {
      if (by === 'host' || !isOwner(by)) return;
      await needs.serial
        .run('held-lines', async () => await held.knowDevices(mayStartFerrets !== undefined))
        .catch((error: unknown) => needs.diagnostics.warn(wordsOf(error)));
    },
    answer,
    startForRounds: async ({ task: id, version }, answerId) => {
      const task = await needs.store.get(id);
      const topic = task === undefined ? null : await topicOf(task);
      if (task === undefined || topic === null) return;
      const words = `The owner starts you: the plan of ${formatTaskRef(task)} (version ${String(version)}) is approved, and the board starts its rounds. You lead them.`;
      await send(topic.ferret, words, `rounds-start-${answerId}`).catch((error: unknown) => {
        throw new BoardUnavailableError(`starting its ferret failed: ${wordsOf(error)}`);
      });
    },
  };
};

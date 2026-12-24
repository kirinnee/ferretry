/**
 * The two things Board does about a ferret's turns and life, built from the ports `wiring.ts` already holds: the turn-end check
 * (Conversation's `turn.ended`) and a started ferret's task (Ferrets' `ferret.started`, today's SessionCards). `wiring.ts` only calls them.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { ferretLife, type FerretLife } from './ferret-tasks-wiring.ts';
import type { ConversationMessages } from './adapters/messages.ts';
import type { SqliteFerretFocus } from './adapters/store/focus-store.ts';
import { type BoardService, BoardTurnCheck, FerretTasks, type TranscriptEvent } from './lib/board/index.ts';
import type { FerretProjects, ProjectAdoption, ProjectBoardService, BoardSwitchService } from './lib/projects/index.ts';
import type { WorkService } from './lib/work/stage-service.ts';

type Diagnostics = { readonly warn: (message: string) => void };

/** The turn-end check: it says what it found and never throws. */
export const buildTurnCheck = (input: {
  readonly kernel: KernelPorts;
  readonly conversation: () => ConversationApi | undefined;
  readonly messages: ConversationMessages;
  readonly service: BoardService;
  readonly focus: SqliteFerretFocus;
  readonly switches: BoardSwitchService;
  readonly projectBoards: ProjectBoardService;
  readonly diagnostics: Diagnostics;
}): ((ferret: string) => Promise<void>) => {
  const { kernel, messages, service, focus, switches, projectBoards, diagnostics } = input;
  const tailEvents = async (ferret: string, limit: number): Promise<readonly TranscriptEvent[]> => {
    const read = await messages.tail(ferret, limit);
    return read.kind === 'read' ? read.events : [];
  };
  const boardOn = async (ferret: string): Promise<boolean> =>
    await switches.isOn(await projectBoards.projectOf(ferret));
  const readable = async (): Promise<boolean> => input.conversation() !== undefined;
  const checkSend = async (ferret: string, sendId: string, message: string): Promise<void> => {
    await messages.send(ferret, message, sendId);
  };
  const turnCheck = new BoardTurnCheck(
    {
      readable,
      boardOn,
      tail: tailEvents,
      focus: {
        focusOf: async ferret => await focus.focusOf(ferret),
        skipOf: async ferret => await focus.skipOf(ferret),
      },
      card: async ref => await service.card(ref.id),
      send: checkSend,
      // GAP: Conversation offers no journal write, so the nudge is logged, not journalled on the ferret.
      record: async (ferret, seen) => kernel.log.info(`board check nudged ${ferret} after: ${seen.join(', ')}`),
      now: () => kernel.clock.nowMs(),
    },
    'fy',
  );
  const turnEnded = async (ferret: string): Promise<void> => {
    await turnCheck
      .check(ferret)
      .catch((error: unknown) => diagnostics.warn(`the board turn check of ${ferret} failed: ${String(error)}`));
  };
  return turnEnded;
};

/** A started ferret's task: the `FerretTasks` rule and the two hooks (`ferret.started`, `ferret.done`) built on it. */
export const buildFerretLife = (input: {
  readonly kernel: KernelPorts;
  readonly ferrets: FerretsApi;
  readonly messages: ConversationMessages;
  readonly service: BoardService;
  readonly work: WorkService;
  readonly focus: SqliteFerretFocus;
  readonly switches: BoardSwitchService;
  readonly projectBoards: ProjectBoardService;
  readonly ferretProjects: FerretProjects;
  readonly adoption: ProjectAdoption;
  readonly diagnostics: Diagnostics;
}): FerretLife & { readonly ferretTasks: FerretTasks } => {
  const { kernel, ferrets, messages, service, work, focus, switches, projectBoards, ferretProjects, adoption } = input;
  const { diagnostics } = input;
  // What the board says to a ferret about its own task (his untriaged ask stays in New): Conversation when it is on, held with a warning when off.
  const tellFerret = async (ferret: string, message: string, key: string): Promise<void> => {
    await messages.send(ferret, message, `board-${key}`);
  };
  const ferretTasks = new FerretTasks({
    board: service,
    work,
    projectBoards,
    starts: {
      projectForStart: async start =>
        await ferretProjects.projectForStart({
          folder: start.cwd,
          ...(start.parent === undefined ? {} : { parent: start.parent }),
        }),
    },
    switches,
    adoption,
    projects: { nameOf: async project => (await projectBoards.project(project))?.name ?? project },
    focus,
    diagnostics,
    bin: 'fy',
    tell: tellFerret,
  });
  const { ferretStarted, ferretDone } = ferretLife(ferretTasks, ferrets, kernel.log, tellFerret);
  return { ferretTasks, ferretStarted, ferretDone };
};

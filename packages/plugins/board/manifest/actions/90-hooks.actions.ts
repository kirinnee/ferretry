/** The hooks Board takes and offers, and the events it publishes and subscribes to. */
import { AgendaContext, AskAnsweredV2, AsksChangedV2, TopicActivity } from '@ferretry/core-asks/contract/v2';
import {
  ArchiveKeeps,
  FerretChanged,
  FerretDone,
  FerretStarted,
  LaunchParts,
  SitrepLines,
  StartDecide,
} from '@ferretry/core-ferrets/contract';
import { ReferenceCatalog, SearchSources, TurnEnded } from '@ferretry/plugin-conversation/contract';
import { LoopsWatchStartedV1 } from '@ferretry/plugin-loops/contract';
import { manifestFragment } from '@ferretry/kernel/manifest';
import { BoardChanged, CardMoved, CardMoving, RoundRoles, WorkDispatch } from '../../contract/index.ts';

export default manifestFragment({
  hooks: {
    takes: [
      { hook: StartDecide, priority: 60 },
      { hook: SitrepLines, priority: 50 },
      // The turn-end checks (D2 #12); Ferrets' `ferret.started` (its task), `ferret.done` (noted on it) and `ferret.changed` (archived: its steps leave).
      { hook: TurnEnded },
      { hook: FerretStarted },
      { hook: FerretDone },
      { hook: FerretChanged },
      // Board's tasks are work Conversation's search finds (`search.sources`).
      { hook: SearchSources },
      // The `&` menu of a ferret's composer: its tasks (reference.catalog, lead ruling 2026-11-07). Asked only when Conversation is on.
      { hook: ReferenceCatalog, key: '&' },
      // The session archive's keep rule (Ferrets' `session.archive-keeps`): every task, so a ferret on one in flight stays live.
      { hook: ArchiveKeeps },
      // Asks reads a ferret's focus task (`agenda.context`) and how many tasks still run on a topic before it archives it (`topic.activity`).
      { hook: AgendaContext, key: 'board' },
      { hook: TopicActivity, key: 'board' },
      // What a launch's compaction texts say of a ferret's task: Board's words, added while Board is on (`compaction` part).
      { hook: LaunchParts },
    ],
    // The live ferrets of a task's rounds, for the planner's capacity, and the takers of the scheduler's orders for work no single
    // ferret holds (a make task's rounds, a watch's timer): Board DECLARES both and Loops contributes them.
    offers: [{ hook: CardMoving, timeoutMs: 200 }, { hook: RoundRoles }, { hook: WorkDispatch }],
  },
  data: {
    publishes: [CardMoved, BoardChanged],
    // `loops.v1.watch-started`: a watch now runs on a task, so the topic it hangs on is brought back if it was archived.
    subscribes: [AskAnsweredV2, AsksChangedV2, LoopsWatchStartedV1],
  },
});

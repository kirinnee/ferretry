/** The scheduler's public surface: pure rules, no I/O. Not wired to storage or routes yet. */
export { BUILT_IN_BLOCK_KINDS, defaultFreedBy, openBlocks } from './blocks.ts';
export { rankOwnerDecisions, type RankedDecision } from './decisions.ts';
export {
  topologicalOrder,
  transitiveDependents,
  waitedOnBy,
  wouldCycle,
  type Edge,
  type TopologicalOrder,
} from './graph.ts';
export { effectivePriority, indexCards } from './priority.ts';
export { plan, type Assignment, type Failed, type Plan, type Preemption, type Stalled } from './scheduler.ts';
export {
  parseScheduleInput,
  type Capacity,
  type CardId,
  type EffectivePriority,
  type Priority,
  type RunningEntry,
  type ScheduleInput,
  type SchedulerBlock,
  type SchedulerCard,
  type SchedulerState,
} from './types.ts';
export { StackKeeper, type StackKeeperPorts, type StackReport } from './stack-keeper.ts';
export { STACK_KIND, retargetBase, stackChange, stackedOn, worksOn } from './stack.ts';

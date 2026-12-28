/**
 * THE LOOPS HALF OF THIS PLUGIN, handed to the plugin that switches it on. The rows of rounds and of watches stand in one file
 * (`loops.sqlite`), so one plugin owns them; but watches are on by themselves and loops only by the owner's own line (`rounds: on`).
 * So this plugin runs the watches, and the `rounds` plugin asks for the rest here. Nobody asks: no loop file is read, no run is stepped.
 */
import { type CallContext, definePort } from '@ferretry/kernel/contract';
import type { LoopNowSource, RoundRolesSource, TaskCourse, WorkDispatchTaker } from '@ferretry/plugin-board/contract';
import type { LoopsApi } from './port.ts';
import type {
  LoopEditRequest,
  LoopHaltAnswer,
  LoopHaltRequest,
  LoopListAnswer,
  LoopNewRequest,
  LoopRunsAnswer,
  LoopSettingsAnswer,
  LoopSettingsPatch,
  LoopTightenRequest,
  LoopWriteAnswer,
} from './requests.ts';
import type { RoundDetail } from './round-detail.ts';
import type { RoundRunRow, RoundStartRequest, RoundStopRequest } from './round-run.ts';
import type { Ruling } from './round/ruling.ts';
import type {
  DesignAnswer,
  DesignRequest,
  FindingsAnswer,
  FindingsRequest,
  RoundsAnswer,
  RuleRequest,
  VerdictAnswer,
  VerdictRequest,
} from './rounds.ts';
import type { LoopRow } from './wire.ts';

interface Given<Param extends string = never, Body = undefined> {
  readonly call: CallContext;
  readonly params: { readonly [Name in Param]: string };
  readonly body: Body;
}

/** What answers each route of the `rounds` plugin, by the name of its row there (`LoopsEndpoints`). The body and the path are read already. */
export interface LoopHandlers {
  listLoops(given: Given): Promise<LoopListAnswer>;
  showLoop(given: Given<'loopId'>): Promise<LoopRow>;
  loopRuns(given: Given<'loopId'>): Promise<LoopRunsAnswer>;
  newLoop(given: Given<never, LoopNewRequest>): Promise<LoopWriteAnswer>;
  editLoop(given: Given<'loopId', LoopEditRequest>): Promise<LoopWriteAnswer>;
  tightenLoop(given: Given<'loopId', LoopTightenRequest>): Promise<LoopWriteAnswer>;
  pauseLoop(given: Given<'loopId'>): Promise<LoopWriteAnswer>;
  resumeLoop(given: Given<'loopId'>): Promise<LoopWriteAnswer>;
  stopLoop(given: Given<'loopId'>): Promise<LoopWriteAnswer>;
  loopSettings(given: Given<'scope'>): Promise<LoopSettingsAnswer>;
  changeLoopSettings(given: Given<'scope', LoopSettingsPatch>): Promise<LoopSettingsAnswer>;
  haltLoops(given: Given<never, LoopHaltRequest>): Promise<LoopHaltAnswer>;
  round(given: Given<'task'>): Promise<RoundsAnswer>;
  submitFindings(given: Given<'task', FindingsRequest>): Promise<FindingsAnswer>;
  submitVerdict(given: Given<'task', VerdictRequest>): Promise<VerdictAnswer>;
  submitDesign(given: Given<'task', DesignRequest>): Promise<DesignAnswer>;
  rule(given: Given<'task', RuleRequest>): Promise<Ruling>;
  startRounds(given: Given<'task', RoundStartRequest>): Promise<RoundRunRow>;
  stopRounds(given: Given<'task', RoundStopRequest>): Promise<RoundRunRow>;
  roundRun(given: Given<'task'>): Promise<RoundRunRow>;
  roundDetail(given: Given<'task'>): Promise<RoundDetail>;
}

export interface RoundsHalf {
  readonly handlers: LoopHandlers;
  /** A store that cannot answer, as the refusal a client reads; any other error stays what it is. */
  restate(error: unknown): unknown;
  readonly api: LoopsApi;
  readonly course: TaskCourse;
  readonly roles: RoundRolesSource;
  readonly dispatch: WorkDispatchTaker;
  readonly loopNow: LoopNowSource;
  beforeListen(): Promise<void>;
}

export interface RoundsHalfApi {
  /** Builds the half once; asked again it answers the same one. */
  start(): RoundsHalf;
}
export const RoundsHalfPort = definePort<RoundsHalfApi>('loops.rounds-half');

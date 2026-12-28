import { endpoint, endpoints, MAX_REQUEST_BODY_BYTES, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import {
  DesignAnswerSchema,
  DesignRequestSchema,
  FindingsAnswerSchema,
  FindingsRequestSchema,
  LoopEditRequestSchema,
  LoopHaltAnswerSchema,
  LoopHaltRequestSchema,
  LoopListAnswerSchema,
  LoopNewRequestSchema,
  LoopRowSchema,
  LoopRunsAnswerSchema,
  LoopSettingsAnswerSchema,
  LoopSettingsPatchSchema,
  LoopTightenRequestSchema,
  LoopWriteAnswerSchema,
  RoundDetailSchema,
  RoundRunRowSchema,
  RoundStartRequestSchema,
  RoundStopRequestSchema,
  RoundsAnswerSchema,
  RuleRequestSchema,
  RulingSchema,
  VerdictAnswerSchema,
  VerdictRequestSchema,
} from '@ferretry/plugin-loops/contract';
import type { z } from 'zod';

/** Words and a few numbers: bounded far below the daemon's own ceiling. */
const text = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: MAX_TEXT_BODY_BYTES });
/** A body whose schema holds a list or a map with no count of its own, or whose longest valid form is past 512 KiB: today's bound. */
const wide = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: MAX_REQUEST_BODY_BYTES });
const loop = { loopId: 'loop id' };
const task = { task: 'task id' };

/** Every route of loops and rounds, once: this plugin serves these rows with the handlers of the loops half, and the app and `fy` call them. */
export const LoopsEndpoints = endpoints({
  // ─── loops ────────────────────────────────────────────────────────────────────────────────────────────────────
  /** A page of loops (`?project=&cursor=&limit=`) and whether every loop is halted. */
  listLoops: endpoint('GET /v1/loops', { response: LoopListAnswerSchema }),
  showLoop: endpoint('GET /v1/loops/:loopId', { response: LoopRowSchema, names: loop }),
  /** A page of one loop's runs, newest first (`?cursor=&limit=`). */
  loopRuns: endpoint('GET /v1/loops/:loopId/runs', { response: LoopRunsAnswerSchema, names: loop }),
  newLoop: endpoint('POST /v1/loops', { ...text(LoopNewRequestSchema), response: LoopWriteAnswerSchema }),
  editLoop: endpoint('POST /v1/loops/:loopId/edit', {
    ...text(LoopEditRequestSchema),
    response: LoopWriteAnswerSchema,
    names: loop,
  }),
  tightenLoop: endpoint('POST /v1/loops/:loopId/tighten', {
    ...text(LoopTightenRequestSchema),
    response: LoopWriteAnswerSchema,
    names: loop,
  }),
  pauseLoop: endpoint('POST /v1/loops/:loopId/pause', { response: LoopWriteAnswerSchema, names: loop }),
  resumeLoop: endpoint('POST /v1/loops/:loopId/resume', { response: LoopWriteAnswerSchema, names: loop }),
  stopLoop: endpoint('POST /v1/loops/:loopId/stop', { response: LoopWriteAnswerSchema, names: loop }),
  loopSettings: endpoint('GET /v1/loop-settings/:scope', { response: LoopSettingsAnswerSchema }),
  /** `set` has no count of its own, so this row keeps the transport's bound. */
  changeLoopSettings: endpoint('PATCH /v1/loop-settings/:scope', {
    ...wide(LoopSettingsPatchSchema),
    response: LoopSettingsAnswerSchema,
  }),
  /** The brake: nothing new starts anywhere until it is cleared. */
  haltLoops: endpoint('POST /v1/loop-halt', { ...text(LoopHaltRequestSchema), response: LoopHaltAnswerSchema }),

  // ─── a make task's rounds: what a reviewer says, and where they stand ─────────────────────────────────────────
  /** The asked round (`?round=`) and one page of its findings and rulings (`?findingsAfter=&rulingsAfter=`). */
  round: endpoint('GET /v1/rounds/:task', { response: RoundsAnswerSchema, names: task }),
  /** A batch of findings: 25 findings of 12,000 characters each are past 512 KiB in UTF-8, so this row keeps the transport's bound. */
  submitFindings: endpoint('POST /v1/rounds/:task/findings', {
    ...wide(FindingsRequestSchema),
    response: FindingsAnswerSchema,
    names: task,
  }),
  submitVerdict: endpoint('POST /v1/rounds/:task/verdict', {
    ...text(VerdictRequestSchema),
    response: VerdictAnswerSchema,
    names: task,
  }),
  submitDesign: endpoint('POST /v1/rounds/:task/design', {
    ...text(DesignRequestSchema),
    response: DesignAnswerSchema,
    names: task,
  }),
  /** The lead rules that a disputed need does not block. */
  rule: endpoint('POST /v1/rounds/:task/rule', { ...text(RuleRequestSchema), response: RulingSchema, names: task }),
  startRounds: endpoint('POST /v1/rounds/:task/start', {
    ...text(RoundStartRequestSchema),
    response: RoundRunRowSchema,
    names: task,
  }),
  stopRounds: endpoint('POST /v1/rounds/:task/stop', {
    ...text(RoundStopRequestSchema),
    response: RoundRunRowSchema,
    names: task,
  }),
  roundRun: endpoint('GET /v1/rounds/:task/run', { response: RoundRunRowSchema, names: task }),
  /** What the task's detail view draws: the run, the round, the judge and the watch. */
  roundDetail: endpoint('GET /v1/rounds/:task/detail', { response: RoundDetailSchema, names: task }),
});

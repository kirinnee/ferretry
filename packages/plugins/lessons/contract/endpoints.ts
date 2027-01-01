import { endpoint, endpoints } from '@ferretry/kernel/contract';
import type { z } from 'zod';
import { LessonsGlobalDocumentSchema, LessonsGlobalWriteSchema } from './global.ts';
import {
  AgentLessonToolCallSchema,
  AgentLessonToolResultSchema,
  ProposalFromEvidenceRequestSchema,
} from './suggest.ts';
import {
  FerretLessonsPatchResultSchema,
  FerretLessonsPatchSchema,
  FerretLessonsSchema,
  LessonsActionRequestSchema,
  LessonsApplyPreviewSchema,
  LessonsApplyRequestSchema,
  LessonsConfigAnswerSchema,
  LessonsConfigPatchSchema,
  LessonsConfigSchema,
  LessonsFerretSchema,
  LessonsPatchResponseSchema,
  LessonsRunRequestSchema,
  LessonsScanEstimateSchema,
  LessonsScanProgressSchema,
  LessonsScanRequestSchema,
  LessonsScanViewSchema,
  LessonsStatusSchema,
  ProposalViewSchema,
  RunManifestSchema,
} from './wire.ts';

/** A lesson's body is a sentence, so it is bounded far below the daemon's own ceiling. */
const body = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: 64 * 1024 });
const names = { id: 'proposal id' };

/** Every Lessons route, once: the daemon half serves these rows, and the app and the CLI call them. */
export const LessonsEndpoints = endpoints({
  status: endpoint('GET /v1/lessons/status', { response: LessonsStatusSchema }),
  config: endpoint('GET /v1/lessons/config', { response: LessonsConfigSchema }),
  /** Answers the settings in effect afterwards; `held` names what waits for the owner. */
  configure: endpoint('PATCH /v1/lessons/config', {
    ...body(LessonsConfigPatchSchema),
    response: LessonsConfigAnswerSchema,
  }),
  /** Every lesson, or with `?state=` those in one state. */
  list: endpoint('GET /v1/lessons/proposals', { response: ProposalViewSchema.array() }),
  fromEvidence: endpoint('POST /v1/lessons/proposals/from-evidence', {
    ...body(ProposalFromEvidenceRequestSchema),
    response: AgentLessonToolResultSchema,
  }),
  /** Accept, reject, reword, categorize or reopen one lesson. Accepting writes no file. */
  judge: endpoint('POST /v1/lessons/proposals/:id', {
    ...body(LessonsActionRequestSchema),
    response: ProposalViewSchema,
    names,
  }),
  patch: endpoint('GET /v1/lessons/proposals/:id/patch', { response: LessonsPatchResponseSchema, names }),
  /** Exactly what `apply` would write, and the etag that pins it. */
  applyPreview: endpoint('GET /v1/lessons/proposals/:id/apply-preview', { response: LessonsApplyPreviewSchema, names }),
  /** Writes the previewed diff, only if the file still has the previewed etag. */
  apply: endpoint('POST /v1/lessons/proposals/:id/apply', {
    ...body(LessonsApplyRequestSchema),
    response: ProposalViewSchema,
    names,
  }),
  global: endpoint('GET /v1/lessons/global', { response: LessonsGlobalDocumentSchema }),
  /** Rewrites the whole Global document, only if it still has `etag`. */
  writeGlobal: endpoint('PUT /v1/lessons/global', {
    ...body(LessonsGlobalWriteSchema),
    response: LessonsGlobalDocumentSchema,
  }),
  /** Mines now; `spawn` also starts the miner ferrets. */
  run: endpoint('POST /v1/lessons/run', { ...body(LessonsRunRequestSchema), response: RunManifestSchema }),
  /**
   * Which ferrets are instructed to file lessons. All of them is one record for every ferret ever started; `?ferret=` answers that one alone,
   * `?which=running` those that run now, `?which=named` those the lessons quote.
   */
  ferrets: endpoint('GET /v1/lessons/ferrets', { response: FerretLessonsSchema.array() }),
  /** Switches one ferret; a running one is re-instructed with a queued message that costs it a turn. */
  setPassive: endpoint('PATCH /v1/ferrets/:ferretId/lessons', {
    ...body(FerretLessonsPatchSchema),
    response: FerretLessonsPatchResultSchema,
  }),
  /** The ferrets a view names: id, name and folder. */
  directory: endpoint('GET /v1/lessons/directory', { response: LessonsFerretSchema.array() }),
  /** What a scan would read and cost. Spends nothing. */
  estimate: endpoint('POST /v1/lessons/scan/estimate', {
    ...body(LessonsScanRequestSchema),
    response: LessonsScanEstimateSchema,
  }),
  scan: endpoint('GET /v1/lessons/scan', { response: LessonsScanViewSchema }),
  /** Starts a scan. Explicit only: nothing ever starts one by itself. */
  startScan: endpoint('POST /v1/lessons/scan', {
    ...body(LessonsScanRequestSchema),
    response: LessonsScanProgressSchema,
    status: 201,
  }),
  cancelScan: endpoint('POST /v1/lessons/scan/cancel', { response: LessonsScanProgressSchema }),
  /** A ferret files one lesson as itself. */
  suggest: endpoint('POST /v1/lessons/suggest', {
    ...body(AgentLessonToolCallSchema),
    response: AgentLessonToolResultSchema,
  }),
});

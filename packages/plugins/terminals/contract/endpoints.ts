import { endpoint, endpoints, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import { z } from 'zod';
import {
  JobAttachmentListViewSchema,
  JobAttachmentRegisterSchema,
  JobAttachmentRemovedSchema,
  JobAttachmentViewSchema,
  JobDetachAllViewSchema,
  JobDetachRequestSchema,
  JobListViewSchema,
  JobOutputViewSchema,
  JobStartRequestSchema,
  JobViewSchema,
} from './jobs.ts';
import {
  CleanUpPassRemovedSchema,
  CleanUpPassRequestSchema,
  CleanUpPassResultSchema,
  CleanUpPassViewSchema,
  EndAnswerRequestSchema,
  EndAnswerResultSchema,
  EndOutsideRequestSchema,
  EndOutsideResultSchema,
  EndStatusSchema,
  EndRequestListSchema,
} from './end-outside.ts';
import { LimitsPanelViewSchema } from './limits-view.ts';
import {
  SessionAttachTargetSchema,
  SessionConsoleInputRequestSchema,
  SessionConsoleInputResultSchema,
  SessionProcessListSchema,
  SessionProcessOutputSchema,
  SessionProcessStopResultSchema,
} from './processes.ts';
import { SurfaceControlViewSchema } from './surface-control.ts';
import {
  CloseFinishedTerminalsResponseSchema,
  CloseTerminalResponseSchema,
  CreateTerminalRequestSchema,
  RenameTerminalRequestSchema,
  SurfaceControlRequestSchema,
  TerminalHoldersViewSchema,
  TerminalListViewSchema,
  TerminalViewSchema,
} from './wire.ts';

/** Every body here is read up to the daemon's one text ceiling, as it always was. */
const body = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: MAX_TEXT_BODY_BYTES });

/** A tool call: the tool's name, and whatever input that tool takes (its own schema judges it, in the handler). */
export const TerminalToolCallSchema = z.looseObject({ tool: z.string().min(1).max(64) });

/** A tool's answer (the kernel's `ToolResult`): the rendered text, whether it was a refusal, and the report as `data`. */
export const TerminalToolAnswerSchema = z.looseObject({
  text: z.string(),
  isError: z.boolean().optional(),
  data: z.unknown().optional(),
});

/**
 * Every JSON route of Terminals, once: the daemon half serves these rows, and the app and `fy` call them. The terminal's
 * own stream (a socket) and the pane snapshot (plain text) are not JSON, so they stay plain handlers beside the table.
 */
export const TerminalsEndpoints = endpoints({
  // ─── terminals ──────────────────────────────────────────────────────────────────────────────────────────────────
  /** Who holds the open terminals across every ferret, and how many slots remain. */
  holders: endpoint('GET /v1/terminals', { response: TerminalHoldersViewSchema }),
  /** Closes the terminals of every finished or removed ferret; a live one is never touched. */
  closeFinished: endpoint('POST /v1/terminals/close-finished', { response: CloseFinishedTerminalsResponseSchema }),
  list: endpoint('GET /v1/ferrets/:ferretId/terminals', { response: TerminalListViewSchema }),
  /** Opens a terminal. The body may be `{}`; who opened it is read from the credential, never the body. */
  create: endpoint('POST /v1/ferrets/:ferretId/terminals', {
    ...body(CreateTerminalRequestSchema),
    response: TerminalViewSchema,
    status: 201,
  }),
  rename: endpoint('PATCH /v1/ferrets/:ferretId/terminals/:terminalId', {
    ...body(RenameTerminalRequestSchema),
    response: TerminalViewSchema,
  }),
  close: endpoint('DELETE /v1/ferrets/:ferretId/terminals/:terminalId', { response: CloseTerminalResponseSchema }),
  /** What the ferret's own agent tools did, and who holds each terminal now. */
  controlView: endpoint('GET /v1/ferrets/:ferretId/surfaces/terminals/control', { response: SurfaceControlViewSchema }),
  /** A person takes a terminal over from the ferret, hands it back, or hands one over. */
  control: endpoint('POST /v1/ferrets/:ferretId/surfaces/terminals/control', {
    ...body(SurfaceControlRequestSchema),
    response: SurfaceControlViewSchema,
  }),
  /** A person calls one of the ferret's terminal tools as that ferret's owner would (`fy terminal … --ferret`). */
  tools: endpoint('POST /v1/ferrets/:ferretId/surfaces/terminals/tools', {
    ...body(TerminalToolCallSchema),
    response: TerminalToolAnswerSchema,
  }),

  // ─── the ferret's own pane ──────────────────────────────────────────────────────────────────────────────────────
  /** The one route that reveals a host tmux address: proof of which pane the ferret runs in. */
  attach: endpoint('GET /v1/ferrets/:ferretId/attach', { response: SessionAttachTargetSchema }),
  /** Types into the ferret's own pane (the Console). The answer is a byte count, never what was typed. */
  consoleInput: endpoint('POST /v1/ferrets/:ferretId/console/input', {
    ...body(SessionConsoleInputRequestSchema),
    response: SessionConsoleInputResultSchema,
  }),
  processes: endpoint('GET /v1/ferrets/:ferretId/processes', { response: SessionProcessListSchema }),
  /** The tail of one process's output, or with `?after=` what was written since. */
  processOutput: endpoint('GET /v1/ferrets/:ferretId/processes/:processId/output', {
    response: SessionProcessOutputSchema,
  }),
  stopProcess: endpoint('POST /v1/ferrets/:ferretId/processes/:processId/stop', {
    response: SessionProcessStopResultSchema,
  }),
  /** What is in force on this machine, and is it working? Read-only: `limits.yaml` has one writer. */
  limits: endpoint('GET /v1/cgroups/config', { response: LimitsPanelViewSchema }),

  // ─── jobs ───────────────────────────────────────────────────────────────────────────────────────────────────────
  jobs: endpoint('GET /v1/ferrets/:ferretId/jobs', { response: JobListViewSchema }),
  startJob: endpoint('POST /v1/ferrets/:ferretId/jobs', { ...body(JobStartRequestSchema), response: JobViewSchema }),
  job: endpoint('GET /v1/ferrets/:ferretId/jobs/:jobId', { response: JobViewSchema }),
  /** The log from `?from=` (or its last `?tail=` lines); `?attachment=` names who is following it. */
  jobOutput: endpoint('GET /v1/ferrets/:ferretId/jobs/:jobId/output', { response: JobOutputViewSchema }),
  stopJob: endpoint('POST /v1/ferrets/:ferretId/jobs/:jobId/stop', { response: JobViewSchema }),
  attachments: endpoint('GET /v1/ferrets/:ferretId/job-attachments', { response: JobAttachmentListViewSchema }),
  registerAttachment: endpoint('POST /v1/ferrets/:ferretId/job-attachments', {
    ...body(JobAttachmentRegisterSchema),
    response: JobAttachmentViewSchema,
  }),
  unregisterAttachment: endpoint('DELETE /v1/ferrets/:ferretId/job-attachments/:attachmentId', {
    response: JobAttachmentRemovedSchema,
  }),
  /** Asks every attachment of a ferret (or of one job) to let go. The body may be `{}`. */
  detachAttachments: endpoint('POST /v1/ferrets/:ferretId/job-attachments/detach', {
    ...body(JobDetachRequestSchema),
    response: JobDetachAllViewSchema,
  }),

  // ─── ending a process outside a ferret's own group (contract/end-outside.ts) ───────────────
  /** A ferret asks, on purpose and with a reason, to end processes outside its own group. Raises one Request, or a pass held. */
  endOutside: endpoint('POST /v1/ferrets/:ferretId/end-outside', {
    ...body(EndOutsideRequestSchema),
    response: EndOutsideResultSchema,
  }),
  /** What became of this ferret's last request (its own, from memory; gone with a daemon restart). */
  endStatus: endpoint('GET /v1/ferrets/:ferretId/end-outside', { response: EndStatusSchema }),
  /** The open end requests, as the Requests modal draws them. */
  endRequests: endpoint('GET /v1/end-requests', { response: EndRequestListSchema }),
  /** The person's yes or no on a card whose rows belong to ferrets or are left over from them (`fleet.use`). */
  answerEnd: endpoint('POST /v1/end-requests/:ask/answer', {
    ...body(EndAnswerRequestSchema),
    response: EndAnswerResultSchema,
  }),
  /** The same for a card with a row that is the person's own or unclear (`terminal.use`). */
  answerEndOwn: endpoint('POST /v1/end-requests/:ask/answer-own', {
    ...body(EndAnswerRequestSchema),
    response: EndAnswerResultSchema,
  }),
  /** One ferret's clean-up pass: a PERSON reads it, gives it (`fleet.configure`) and takes it back (it only narrows); a ferret does none of these. */
  cleanUpPass: endpoint('GET /v1/ferrets/:ferretId/clean-up-pass', { response: CleanUpPassViewSchema }),
  giveCleanUpPass: endpoint('PUT /v1/ferrets/:ferretId/clean-up-pass', {
    ...body(CleanUpPassRequestSchema),
    response: CleanUpPassResultSchema,
  }),
  takeBackCleanUpPass: endpoint('DELETE /v1/ferrets/:ferretId/clean-up-pass', {
    response: CleanUpPassRemovedSchema,
  }),
});

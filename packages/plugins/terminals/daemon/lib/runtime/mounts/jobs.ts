import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, queryValue } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import {
  JobKeySchema,
  type JobAttachmentListView,
  type JobAttachmentView,
  type JobListView,
  type JobOutputView,
  type JobStartedBy,
  type JobStoppedBy,
  type JobView,
  TerminalsEndpoints,
} from '../../../../contract/index.ts';
import { jobStoppedBy } from '../../jobs/policy.ts';
import { restate } from './refusals.ts';
import { rowsOf } from './rows.ts';

/**
 * The job keeper as the routes need it (declared here because the service is an adapter and a route may not import one).
 * The composition root answers it with every text — a command, the log — already masked inside one `Redaction.read`.
 */
export interface JobSubsystem {
  list(sessionId: string): Promise<JobListView>;
  start(
    sessionId: string,
    input: { readonly command: string; readonly cwd?: string; readonly name?: string },
    startedBy: JobStartedBy,
  ): Promise<JobView>;
  get(sessionId: string, key: string): Promise<JobView>;
  output(
    sessionId: string,
    key: string,
    request: { readonly from?: number; readonly tail?: number; readonly attachment?: string },
  ): Promise<JobOutputView>;
  stop(sessionId: string, key: string, stoppedBy: JobStoppedBy): Promise<JobView>;
  registerAttachment(
    sessionId: string,
    input: { readonly jobId: string; readonly pid: number; readonly claudeTaskId?: string },
  ): Promise<JobAttachmentView>;
  unregisterAttachment(sessionId: string, id: string): Promise<void>;
  listAttachments(sessionId: string): Promise<JobAttachmentListView>;
  detachAll(sessionId: string, jobKey?: string): Promise<number>;
}

/**
 * A ferret acts only on its OWN jobs: whatever credential a ferret holds, a path naming another ferret is refused. A person
 * (a device, the host's admin token) acts for any ferret, as for terminals — what a device may do is the `terminal` grant.
 */
function scoped(call: CallContext, ferret: string): JobStartedBy {
  const caller = ferretOf(call);
  if (caller !== undefined && caller !== ferret)
    throw new ApiError(403, 'a ferret acts on its own jobs only', 'forbidden');
  return caller === undefined ? { by: 'person' } : { by: 'agent', sessionId: caller };
}

const jobKey = (raw: string): string => {
  const parsed = JobKeySchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, 'not a job name or id', 'invalid_job');
  return parsed.data;
};

const whole = (value: string | undefined, name: string): number | undefined => {
  if (value === undefined || value === '') return undefined;
  if (!/^\d{1,15}$/u.test(value))
    throw new ApiError(400, `query parameter "${name}" must be a whole number`, 'invalid_query');
  return Number(value);
};

/** The job rows, answered. Each one checks the caller FIRST: a ferret never reaches another ferret's jobs. */
export function jobRouteHandlers(
  jobs: JobSubsystem,
  /** The ferret in whose terminal the call was typed, when it was. */
  typedBy: (call: CallContext) => Promise<string | undefined> = async () => undefined,
) {
  return serveEndpoints(
    rowsOf(
      TerminalsEndpoints,
      'jobs',
      'startJob',
      'job',
      'jobOutput',
      'stopJob',
      'attachments',
      'registerAttachment',
      'unregisterAttachment',
      'detachAttachments',
    ),
    {
      jobs: async ({ call, params }) => {
        scoped(call, params.ferretId);
        return await jobs.list(params.ferretId);
      },
      startJob: async ({ call, params, body }) => {
        const own = scoped(call, params.ferretId);
        const typed = await typedBy(call);
        const startedBy: JobStartedBy = typed === undefined ? own : { by: 'agent', sessionId: typed };
        return await jobs.start(
          params.ferretId,
          {
            command: body.command,
            ...(body.cwd === undefined ? {} : { cwd: body.cwd }),
            ...(body.name === undefined ? {} : { name: body.name }),
          },
          startedBy,
        );
      },
      job: async ({ call, params }) => {
        scoped(call, params.ferretId);
        return await jobs.get(params.ferretId, jobKey(params.jobId));
      },
      jobOutput: async ({ call, params }) => {
        scoped(call, params.ferretId);
        const from = whole(queryValue(call.request, 'from'), 'from');
        const tail = whole(queryValue(call.request, 'tail'), 'tail');
        const attachment = queryValue(call.request, 'attachment');
        return await jobs.output(params.ferretId, jobKey(params.jobId), {
          ...(from === undefined ? {} : { from }),
          ...(tail === undefined ? {} : { tail }),
          ...(attachment === undefined ? {} : { attachment }),
        });
      },
      stopJob: async ({ call, params }) => {
        scoped(call, params.ferretId);
        // Who asked is read from Gate's standing on the call, never from the request.
        const stoppedBy = jobStoppedBy({
          warden: call.credential?.tokenClass === 'warden',
          ferret: ferretOf(call),
          agent: isFerretCall(call),
          jobOwner: params.ferretId,
        });
        return await jobs.stop(params.ferretId, jobKey(params.jobId), stoppedBy);
      },
      attachments: async ({ call, params }) => {
        scoped(call, params.ferretId);
        return await jobs.listAttachments(params.ferretId);
      },
      registerAttachment: async ({ call, params, body }) => {
        scoped(call, params.ferretId);
        return await jobs.registerAttachment(params.ferretId, {
          jobId: body.jobId,
          pid: body.pid,
          ...(body.claudeTaskId === undefined ? {} : { claudeTaskId: body.claudeTaskId }),
        });
      },
      unregisterAttachment: async ({ call, params }) => {
        scoped(call, params.ferretId);
        await jobs.unregisterAttachment(params.ferretId, params.attachmentId);
        return { ok: true as const };
      },
      detachAttachments: async ({ call, params, body }) => {
        scoped(call, params.ferretId);
        return { detached: await jobs.detachAll(params.ferretId, body.jobId) };
      },
    },
    restate,
  );
}

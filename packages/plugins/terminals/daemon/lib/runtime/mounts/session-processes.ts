import { ApiError, queryValue } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import {
  SessionProcessIdSchema,
  type SessionProcessList,
  type SessionProcessOutput,
  type SessionProcessStopResult,
  TerminalsEndpoints,
} from '../../../../contract/index.ts';
import { type FerretDirectory, paneFerret } from './ferret-path.ts';
import { restate } from './refusals.ts';
import { rowsOf } from './rows.ts';

/** A ferret's processes: list, follow one's output, stop one. See `SessionProcessService`. */
export interface SessionProcessSubsystem {
  list(sessionId: string): Promise<SessionProcessList>;
  output(sessionId: string, processId: string, after: number | undefined): Promise<SessionProcessOutput>;
  stop(sessionId: string, processId: string): Promise<SessionProcessStopResult>;
}

function processId(raw: string): string {
  const parsed = SessionProcessIdSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, 'the process id in the path is not usable', 'invalid_process_id');
  return parsed.data;
}

function after(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0)
    throw new ApiError(400, 'query parameter "after" must be a byte offset', 'invalid_query');
  return value;
}

/**
 * The Processes tab's three routes (G34): `terminal` / `use` on all three, because each is something a ferret's
 * terminal already lets its holder do — the LIST is every command line under the pane, an OUTPUT read is what those
 * commands print, STOP is SIGTERM to a command the agent started (less than typing Ctrl-C into the Console). The
 * manifest's descriptors carry that, and Stop is audited as `terminal.input`. Every string they answer is scrubbed
 * by the service (S17); the route guard is `secrets`.
 */
export function processRoutes(processes: SessionProcessSubsystem, ferrets: FerretDirectory) {
  return serveEndpoints(
    rowsOf(TerminalsEndpoints, 'processes', 'processOutput', 'stopProcess'),
    {
      processes: async ({ params }) => {
        await paneFerret(ferrets, params.ferretId);
        return await processes.list(params.ferretId);
      },
      processOutput: async ({ call, params }) => {
        const process = processId(params.processId);
        const offset = after(queryValue(call.request, 'after'));
        await paneFerret(ferrets, params.ferretId);
        return await processes.output(params.ferretId, process, offset);
      },
      stopProcess: async ({ params }) => {
        const process = processId(params.processId);
        await paneFerret(ferrets, params.ferretId);
        return await processes.stop(params.ferretId, process);
      },
    },
    restate,
  );
}

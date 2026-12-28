import type { RouteHandler } from '@ferretry/kernel/contract';
import { WorkTriageNewRequestSchema, workWire } from '../../contract/index.ts';
import type { NewTriagedTask } from '../lib/ask-first/new-task.ts';
import { answer, boardCaller, parseBody } from './http.ts';
import { requestIdOf } from './work.ts';

/** `POST /v1/board/triage`: a wish becomes a task and is triaged, in one step. WHOSE task it is comes from the credential. */
export const triageNewRoutes = (
  tasks: Pick<NewTriagedTask, 'make'>,
): { readonly 'POST /v1/board/triage': RouteHandler } => ({
  'POST /v1/board/triage': async call => {
    const caller = boardCaller(call);
    const request = await parseBody(call, WorkTriageNewRequestSchema);
    return await answer(async () => workWire(await tasks.make(request, caller, requestIdOf(call))));
  },
});

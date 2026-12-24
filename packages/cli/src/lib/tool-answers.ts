import { KERNEL_REFUSALS } from '@ferretry/kernel/contract';
import type { FollowingClient } from './client.ts';
import { classifyUnreachable } from './restart.ts';

/** The daemon was not reached at all: nothing left this process, so asking again is asking once. */
export const TOOL_NOT_SENT =
  'Ferretry’s daemon is not reachable, so this tool call was NOT sent. It is safe to try again.';

/** The call was handed to the daemon and no answer came back: whether it ran is not known, and it is never sent again by itself. */
export const TOOL_UNKNOWN =
  'This tool call was handed to Ferretry’s daemon but no answer came back, so it may or may not have run. It was NOT sent again. Check the result before you try again.';

/**
 * This process had already seen the daemon match, and the machine was updated since: these tools belong to the build
 * before. Nothing was sent. `fy mcp serve` lives as long as its ferret, so asking again helps only where a fresh `fy` can be
 * started (it hands the line over, `docs/agent-tools.md`) and otherwise the ferret has to be restarted.
 */
export const TOOL_MACHINE_UPDATED =
  'These Ferretry tools are from before the machine was updated, so this call was NOT sent. The Ferretry commands in the shell still work. Trying again right away will not help; it may work in a minute, once the new fy is installed here, and otherwise the tools come back when this ferret is restarted.';

/** A refusal or answer the daemon itself gave carries an HTTP `status`: it is the daemon's own words and is left as it is. */
const answeredByDaemon = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && typeof (error as { status?: unknown }).status === 'number';

const timedOut = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  ['TimeoutError', 'AbortError'].includes((error as { name?: unknown }).name as string);

/**
 * What a failed tool call says: a connection that was refused never reached the daemon (NOT sent, safe to retry); one that
 * was reset, or ran past its deadline, may have been handed over (UNKNOWN, never sent again). Any other failure (a refusal
 * of the guard, a daemon's own answer) keeps its own words. The original error stays as the cause. A tool call is not repeatable, so the
 * transport tries again only while every try was refused: a refusal as the LAST outcome means every try was refused.
 */
export function toolFailure(error: unknown): unknown {
  if (answeredByDaemon(error)) return error;
  if ((error as { code?: unknown } | null)?.code === KERNEL_REFUSALS.machineUpdated.code)
    return new Error(TOOL_MACHINE_UPDATED, { cause: error });
  const how = classifyUnreachable(error);
  if (how === 'refused') return new Error(TOOL_NOT_SENT, { cause: error });
  if (how === 'dropped' || timedOut(error)) return new Error(TOOL_UNKNOWN, { cause: error });
  return error;
}

/** The client `fy mcp serve` calls tools through, with the two sentences above in place of a transport's own. */
export function withToolAnswers(client: FollowingClient): FollowingClient {
  return {
    ...client,
    tool: async (name, input) => {
      try {
        return await client.tool(name, input);
      } catch (error) {
        throw toolFailure(error);
      }
    },
  };
}

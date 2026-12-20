import type { CodexProtocolStopResult, CodexProtocolThread } from '../../../contract/protocol-route.ts';
import type { TurnInterruptParams } from '../../../contract/app-server/generated/0.174.0/v2/TurnInterruptParams.ts';
import type { CodexEvent } from '../../lib/app-server/events.ts';
import { threadView, type CodexView } from '../../lib/app-server/view.ts';

/** Compare the caller's turn with the fresh view, then let the server enforce the same precondition. */
export async function stopProtocol(
  thread: CodexProtocolThread<CodexEvent, CodexView>,
  expectedTurnId: string,
): Promise<CodexProtocolStopResult> {
  if (thread.link.state !== 'ready') return { kind: 'unavailable', reason: 'link-down' };
  const view = threadView(thread.view(), thread.threadId);
  if (
    view === undefined ||
    view.status === 'unknown' ||
    view.status === 'notLoaded' ||
    view.status === 'systemError' ||
    view.activeTurnId === undefined ||
    view.activeTurnId !== expectedTurnId
  )
    return { kind: 'unavailable', reason: 'stale-turn' };
  const params = { threadId: thread.threadId, turnId: view.activeTurnId } satisfies TurnInterruptParams;
  const answer = await thread.link.request('turn/interrupt', params);
  return answer.ok
    ? { kind: 'interrupted', turnId: view.activeTurnId }
    : { kind: 'unavailable', reason: answer.reason };
}

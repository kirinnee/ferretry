import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { DoneTask, DoneCheckPorts, DoneFerret, WardenFocusTask } from './lib/index.ts';
import { isTerminalStatus, type WardenSessionView } from './lib/types.ts';
import { readSends } from './stuck-ports.ts';

/** What the facts read needs from the rest of the Warden. */
export interface DoneFactsDeps {
  readonly ferrets: Pick<FerretsApi, 'get' | 'prompt'>;
  readonly conversation: Pick<ConversationApi, 'queue' | 'sends'>;
  /** The ferret's focus task with its lanes; `undefined` when Board is off, it has none or it could not be read. */
  focusCard(sessionId: string): Promise<WardenFocusTask | undefined>;
  /** Why a person's hands are on it, or `undefined` (the stuck ladder's own check: a check that cannot be made answers a reason). */
  held(sessionId: string): Promise<string | undefined>;
  /** The launch it is on now (`L<n>`), or `undefined` when that cannot be told. */
  launch(sessionId: string): Promise<string | undefined>;
}

/** Live ferrets started under `id`, however deep (a loop in the records ends the walk). */
export function liveHelpersOf(id: string, fleet: readonly WardenSessionView[]): number {
  const seen = new Set<string>([id]);
  let frontier = [id];
  let live = 0;
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const session of fleet) {
      const parent = session.config.parent;
      if (parent === undefined || !frontier.includes(parent) || seen.has(session.config.id)) continue;
      seen.add(session.config.id);
      next.push(session.config.id);
      if (!isTerminalStatus(session.state.status)) live += 1;
    }
    frontier = next;
  }
  return live;
}

/** The task as the rule reads it: lane category, PR states, whether a review (a doc) is linked. */
export function doneTaskOf(focus: WardenFocusTask): DoneTask {
  const { task, laneSet } = focus;
  return {
    id: task.id,
    category: laneSet?.lanes.find(lane => lane.id === task.laneId)?.category,
    prs: task.links.prs.map(pr => ({ number: pr.number, state: pr.state })),
    reviewLinked: task.links.docs.length > 0,
  };
}

/**
 * One ferret's facts for the done check, read NOW from Ferrets (its state, mode, declared waits and long work, whether it said
 * done, what its screen asks), Conversation (a queued or unsent message), Board (its task) and the stuck ladder's own hold check.
 * Any read that throws, or answers nothing, makes the fact `unknown` or the whole read `undefined`: a refusal.
 */
export function doneFacts(deps: DoneFactsDeps): DoneCheckPorts['facts'] {
  return async (session, fleet): Promise<DoneFerret | undefined> => {
    const id = session.config.id;
    const [found, asked, launch] = await Promise.all([
      deps.ferrets.get(id as FerretId),
      deps.ferrets.prompt?.(id as FerretId),
      deps.launch(id),
    ]);
    if (found === undefined || asked === undefined || launch === undefined) return undefined;
    const atPrompt =
      found.state === 'idle' &&
      session.state.turnState === 'your-turn' &&
      asked.turnState !== 'needs-input' &&
      asked.permissionRequest === undefined &&
      asked.dialog === undefined &&
      asked.prompt === undefined;
    const [pending, held, focus] = await Promise.all([
      pendingOf(deps.conversation, id as FerretId),
      deps.held(id).catch(() => 'whether a person holds it could not be read'),
      deps.focusCard(id).catch(() => undefined),
    ]);
    return {
      sessionId: id,
      name: session.config.teammate ?? id,
      launch,
      state: found.state,
      mode: found.mode ?? 'interactive',
      reviewer: found.purpose === 'review',
      waiting: found.waiting !== undefined,
      ...(found.working === undefined ? {} : { workingUntil: found.working.until }),
      finished: found.finishedAt !== undefined,
      ...(atPrompt && session.state.turnStateAt !== undefined ? { idleSince: session.state.turnStateAt } : {}),
      liveHelpers: liveHelpersOf(id, fleet),
      pending,
      held,
      task: focus === undefined ? undefined : doneTaskOf(focus),
    };
  };
}

/** Whether a message to the ferret is queued, or accepted and not yet delivered; `unknown` when Conversation cannot say. */
async function pendingOf(
  conversation: Pick<ConversationApi, 'queue' | 'sends'>,
  id: FerretId,
): Promise<'none' | 'some' | 'unknown'> {
  try {
    const [queue, sends] = await Promise.all([conversation.queue(id), readSends(conversation as ConversationApi, id)]);
    const open = sends.some(
      send => send.typedNotSent === true || send.fate === 'accepted' || send.fate === 'queued' || send.held === true,
    );
    return queue.messages.length > 0 || open ? 'some' : 'none';
  } catch {
    return 'unknown';
  }
}

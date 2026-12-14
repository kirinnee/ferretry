import {
  isDirectSend,
  type LedgerRecord as SendRecord,
  type SendPaneObservation,
  sendPayload,
  type SendTarget,
  type SessionId,
  type SessionSendSettings,
  showsOwnText,
  strandableText,
  strandedSend,
  heldForTyping,
  isUpdateUnconfirmed,
  type MergeHead,
  type SendTerminal,
} from '../../../contract/index.ts';
import type { SessionSendPorts } from './service.ts';
import * as takenBack from './taken-back.ts';

/**
 * THE OWNER'S NEXT WORDS AFTER A SPEECH-WINS REWIND, sent by the same Enter that sends the rewound ones (`finishOwnDraft`
 * calls this; the rules for WHICH rewind qualifies are `takenBack.mergeableRewind`). One turn answers both messages where
 * two used to: the rewound words were pressed alone, and the next message queued behind them as a second reply.
 */

/** What this file reads of the service it serves, so it keeps no state of its own. */
export interface MergeEnvironment {
  readonly ports: SessionSendPorts;
  readonly settings: SessionSendSettings;
  /** A pane where Enter submits the composer. */
  finishable(pane: SendPaneObservation): boolean;
  target(id: SessionId): Promise<SendTarget>;
}

/** What a merge that typed something says: both went by one Enter, or nothing proved where they went. */
export type MergeOutcome = { readonly kind: 'merged' } | { readonly kind: 'merge_unproven' };

/**
 * One Enter for a speech-wins rewind AND the owner's next message, under the caller's lock: the head's words are typed
 * after the rewound ones (never erasing them) and the one Enter sends both. The same proofs as pressing the rewind alone
 * (`enterOwnText`) — idle, undialogued, nobody typing, the box exactly the rewound words, whole and unclipped, the one
 * send it could be — read AGAIN from a fresh look immediately before the first key, and a head that is not a short plain
 * message typed as itself is never merged. `undefined` before any key means "not merged": the caller finishes the rewind
 * as it always did (and the repair this spent is given back).
 */
export async function mergeOwnDraft(
  env: MergeEnvironment,
  id: SessionId,
  rewound: SendRecord,
  head: MergeHead,
  seen: SendPaneObservation,
): Promise<MergeOutcome | undefined> {
  if (env.ports.terminal.appendAndSubmitComposer === undefined || isUpdateUnconfirmed(rewound)) return undefined;
  let addition: string;
  try {
    addition = sendPayload(head.text);
  } catch {
    return undefined;
  }
  const target = await env.target(id);
  if (addition.trim() === '' || !isDirectSend(target, addition, env.settings)) return undefined;
  // The first look is the caller's; the proofs are asked again of a fresh one, so nothing changed since is keyed.
  const pane = await env.ports.terminal.observe(id);
  for (const look of [seen, pane]) {
    const records = await env.ports.ledger.list(id);
    const text = strandableText(rewound, records);
    const draft = !env.finishable(look) || heldForTyping(look, 'daemon') ? undefined : look.draft;
    if (
      text === undefined ||
      draft === undefined ||
      !showsOwnText(draft, text) ||
      !takenBack.showsWholeTakenBack(draft, text) ||
      strandedSend(draft, records)?.sendId !== rewound.sendId ||
      records.some(record => record.sendId === head.sendId) ||
      !(await takenBack.mergeableRewind(env.ports, id, rewound))
    )
      return undefined;
  }
  const baseText = strandableText(rewound, await env.ports.ledger.list(id)) as string;
  /** What the ONE Enter sends, and the ONLY text that proves either send from now on (`joinedInto`, the tracker). */
  const joined = `${baseText}\n${addition}`;
  // Read BEFORE the first key: only a user record written after it proves the joined text (`evidenceNotBefore`).
  const pressedAt = env.ports.clock.now();
  const accepted = await env.ports.ledger.accept(id, {
    sendId: head.sendId,
    acceptedAt: pressedAt,
    acceptedTurn: target.turn,
    path: 'direct',
    message: addition,
    matchText: joined,
    joinedInto: rewound.sendId,
    evidenceNotBefore: pressedAt,
    fate: 'accepted',
    attempt: 1,
    attemptAt: pressedAt,
    senderKind: 'human',
    ...(head.by === undefined ? {} : { by: head.by }),
  });
  if (!accepted.created) return undefined;
  // The repair is counted BEFORE the key, as an Enter on the rewound words alone is; the rewound send's text is now the
  // joined text, so a later rewind of what this Enter sends is still claimed whole, as one send (review finding 5).
  await env.ports.ledger.settle(id, rewound.sendId, { ...takenBack.countedEnter(rewound), matchText: joined });
  let outcome: Awaited<ReturnType<NonNullable<SendTerminal['appendAndSubmitComposer']>>>;
  try {
    outcome = await env.ports.terminal.appendAndSubmitComposer(id, baseText, addition, 'daemon');
  } catch {
    // Keys may have gone: never withdrawn and never typed again. The row says so, and the tracker settles it.
    outcome = 'stuck';
  }
  await env.ports.repository.journal(id, 'control.send_merged', {
    sendId: head.sendId,
    into: rewound.sendId,
    outcome,
  });
  if (outcome === 'absent') {
    // Nothing was typed or pressed: the head's row, the spent repair and the text are given back, and the rewind goes on
    // as before.
    await env.ports.ledger.withdraw(id, head.sendId, 'nothing was typed');
    await env.ports.ledger.settle(id, rewound.sendId, {
      retractionRepairs: rewound.retractionRepairs,
      matchText: rewound.matchText,
    });
    return undefined;
  }
  if (outcome === 'stuck') {
    // Typed and no Enter: the rewound send is not open again (no key sent it) and its repair is given back. The words
    // stay where they are, the head's row says so, and only a record of the joined text can ever prove it.
    await env.ports.ledger.settle(id, rewound.sendId, { retractionRepairs: rewound.retractionRepairs });
    await env.ports.ledger.settle(id, head.sendId, { typedNotSent: true, deadlineAt: undefined });
    return { kind: 'merge_unproven' };
  }
  // ONE Enter went (`submitted`, or `holding`: the box had not left yet). The rewound send is open again under the
  // Enter's floor, and NEITHER is settled here: the tracker proves both from one record of the joined text, or neither.
  await takenBack.reopenedRetraction(env.ports, id, rewound, pressedAt);
  await env.ports.ledger.settle(id, head.sendId, {
    typedNotSent: outcome === 'holding' ? true : undefined,
    deadlineAt: undefined,
    attemptAt: env.ports.clock.now(),
  });
  return outcome === 'submitted' ? { kind: 'merged' } : { kind: 'merge_unproven' };
}

/**
 * NO LOGIN HAS ROOM: EVERYBODY IN THE CHAIN HEARS IT ONCE (owner, 2026-12-25 8:28 AM PST: "bubble up to the top level, notifying
 * everyone in the chain").
 *
 * A stop that carries a chain key (`tellLeads`) tells every live AUTONOMOUS lead above the first parent ONE passive line, "for your
 * information, no answer needed", at the look it first sees the stop. The parent is not one of them: it is asked the stop's real
 * question by the ladder, and the ferret a person drives is not one of them either (the owner is the end of the chain and nothing
 * is ever typed into their chat). Ferrets of one episode share the chain key, so ten children of one login are ONE line for each
 * lead, with the count named, and the line is sent again for nothing: not at the next look, not after a restart, not because a
 * number changed. The line's send id is made from the lead and the chain key alone, so the mailbox's own receipt says "told once"
 * after a restart too, and the service keeps no file of it.
 *
 * Pure: the line and the fleet arrive through the arguments.
 */
import { createHash } from 'node:crypto';
import { clipAtWord } from './protocol.ts';
import type { ParentLine, ParentLook } from './stop-points.ts';

/** The leads that hear the line: ready, autonomous, above the parent that is asked first. Nobody ready: nobody. */
export function chainRecipients(line: ParentLine): readonly ParentLook[] {
  const first = line.parents.findIndex(parent => parent.state === 'ready');
  if (first < 0) return [];
  return line.parents.slice(first + 1).filter(parent => parent.state === 'ready' && parent.person !== true);
}

/** The first parent that is asked (its name, for the line), or none. */
export function chainAsked(line: ParentLine): ParentLook | undefined {
  return line.parents.find(parent => parent.state === 'ready');
}

/** One line per lead and chain key: the same lead and key is the same send, whatever else changed. */
export function chainSendId(lead: string, chainKey: string): string {
  return `warden-stop-chain-${createHash('sha256')
    .update(JSON.stringify([lead, chainKey]))
    .digest('hex')}`;
}

/** What one lead is told: how many ferrets, what happened, who is asked first, and that nothing is asked of them. */
export function chainMessage(
  sentences: readonly string[],
  names: readonly string[],
  askedName: string | undefined,
): string {
  const count = names.length;
  const head =
    count === 1
      ? (sentences[0] ?? 'A ferret under you cannot go on.')
      : `${String(count)} ferrets under you cannot go on (${names.slice(0, 5).join(', ')}${count > 5 ? `, and ${String(count - 5)} more` : ''}). ${sentences[0] ?? ''}`;
  const who = askedName === undefined ? '' : ` ${askedName} is asked first;`;
  return clipAtWord(
    `Warden notice, for your information only, no answer is needed:${who} if nobody can help, the owner is told. ${head}`.replaceAll(
      /\s+/gu,
      ' ',
    ),
    900,
  );
}

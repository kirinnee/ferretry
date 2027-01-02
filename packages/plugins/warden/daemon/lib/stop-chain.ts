/**
 * NO LOGIN HAS ROOM: ONE FERRET HEARS IT, ONCE (the rule of `@ferretry/core-ferrets/contract/who-hears`).
 *
 * A stop that carries a chain key (`tellLeads`) tells ONE ferret above the stopped one a single passive line, "for your information,
 * no answer needed", at the look it first sees the stop: the first ferret above that a person drives, else the nearest lead that is
 * still there, else nobody. It never goes on to a second ferret after a quiet while. The ferret that is asked the stop's real question
 * by the ladder is never told this line too (one event, one line for each ferret), so when it is the hearer, nothing more is sent.
 * Ferrets of one episode share the chain key, so ten children of one login are ONE line for the hearer, with the count named, and the
 * line is not sent again for nothing: not at the next look, not after a restart, not because a number changed. The line's send id
 * is made from the hearer and the chain key alone, so the mailbox's own receipt says "told once" after a restart too, and the service
 * keeps no file of it.
 *
 * Pure: the line and the fleet arrive through the arguments.
 */
import { createHash } from 'node:crypto';
import { whoHears, type HearerReader } from '@ferretry/core-ferrets/contract/who-hears';
import { clipAtWord } from './protocol.ts';
import type { ParentLine, ParentLook } from './stop-points.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/**
 * What `whoHears` reads of a ferret, from the same records `lead.ts` reads for a lead (`config.parent`, `config.mode`, the status): a
 * ferret that is not in the records does not exist, and one that ended, or whose login ended (it cannot take a passive line), is not there.
 * `lead` is the lead a plugin named for the stop: the first ferret's line begins there, as the ladder's own line does.
 */
export function hearerReader(
  fleet: ReadonlyMap<string, WardenSessionView>,
  stopped: { readonly id: string; readonly lead?: string },
): HearerReader {
  return async ferret => {
    const view = fleet.get(ferret);
    if (view === undefined) return undefined;
    // The stopped ferret is never its own hearer, a person driving it or not: the line is about what stands ABOVE it.
    const itself = ferret === stopped.id;
    const parent = itself ? (stopped.lead ?? view.config.parent) : view.config.parent;
    return {
      ...(parent === undefined ? {} : { parent }),
      mode: itself ? 'auto' : view.config.mode,
      ended: isTerminalStatus(view.state.status) || view.state.status === 'login_ended',
    };
  };
}

/** The first parent that is asked (its name, for the line), or none. */
export function chainAsked(line: ParentLine): ParentLook | undefined {
  return line.parents.find(parent => parent.state === 'ready');
}

/**
 * The ONE lead that hears the line, or nobody: `whoHears` from the stop's first ferret, and never the ferret that is asked first (it has
 * the real question). Nobody ready to be asked: nobody (the owner's item says it). `undefined`: nobody is above, or the only one above is
 * the one asked.
 */
export async function chainHearer(
  first: { readonly id: string; readonly lead?: string },
  line: ParentLine,
  fleet: ReadonlyMap<string, WardenSessionView>,
): Promise<string | undefined> {
  const asked = chainAsked(line);
  if (asked === undefined) return undefined;
  const { hearer } = await whoHears(first.id, hearerReader(fleet, first));
  return hearer === asked.id ? undefined : hearer;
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

import { isCommandName, parseTerminalName, TERMINAL_QUERY, type TerminalHand } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, queryValue } from '@ferretry/kernel/contract';

interface TypedByPorts {
  /** The id of this Ferretry: the name of another one's terminal is no name here. */
  readonly daemonId: string;
  readonly handOf: (name: string) => Promise<TerminalHand | undefined>;
}

/**
 * The ferret whose job or terminal this is to be, where no ferret is behind the call but it was typed in a ferret's terminal: what Ferretry opens
 * from there is that ferret's, so a start in it is too (docs/pack-mode.md). `undefined` for a person. Nothing is done where nobody can say for whom.
 * It reaches what the ferret's own call reaches (docs/agent-tools.md): the terminals and jobs of `owner` only where that is the ferret itself.
 */
export async function typedByFerret(
  call: CallContext,
  owner: string,
  what: 'jobs' | 'terminals',
  ports: TypedByPorts,
): Promise<string | undefined> {
  const ferret = await typedIn(call, ports);
  if (ferret !== undefined && ferret !== owner)
    throw new ApiError(403, `a ferret acts on its own ${what} only`, 'forbidden');
  return ferret;
}

/** What only a person does (a takeover, a hand-over, attaching, tidying up after others), refused where it is typed in a ferret's terminal. */
export async function personsAct(call: CallContext, ports: TypedByPorts): Promise<void> {
  if ((await typedIn(call, ports)) !== undefined)
    throw new ApiError(
      403,
      "This terminal is a ferret's, and only a person may do that: do it from a terminal you opened yourself.",
      'forbidden',
    );
}

/**
 * Said by this computer's own token alone, which is what `fy` speaks with in a terminal: from a device, a warden or anybody else the word is not
 * read at all, so none of them makes a terminal look like a ferret's (`ownership.ts`: derived, not declared).
 */
async function typedIn(call: CallContext, ports: TypedByPorts): Promise<string | undefined> {
  if (ferretOf(call) !== undefined || call.credential?.tokenClass !== 'admin') return undefined;
  const name = queryValue(call.request, TERMINAL_QUERY)?.trim() ?? '';
  const named = parseTerminalName(name);
  if (named?.daemon !== ports.daemonId) return undefined;
  if (isCommandName(named)) return named.owner;
  const hand = await ports.handOf(name).catch(() => {
    throw new ApiError(
      409,
      'Nothing was done: Ferretry could not look whose terminal this was typed in. Try again.',
      'terminal_unread',
    );
  });
  if (hand === undefined)
    throw new ApiError(
      409,
      'Nothing was done: Ferretry does not know the terminal this was typed in any more, so it cannot tell for whom. Open a new terminal in Ferretry, or one outside it, and do it there.',
      'terminal_unknown',
    );
  return hand.by === 'ferret' ? hand.ferret : undefined;
}

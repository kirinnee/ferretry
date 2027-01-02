import { ferretOf } from '@ferretry/core-gate/contract';
import {
  type CallContext,
  NoEffectError,
  parseTerminalName,
  queryValue,
  TERMINAL_QUERY,
} from '@ferretry/kernel/contract';
import { isCommandName, type TerminalHand } from '../../contract/terminal-hand.ts';

export interface TypedInPorts {
  /** The id of this Ferretry: the name of another one's terminal is no name here. */
  readonly daemonId: string;
  /** Whose hand the terminal or job of this name is in; absent while nothing runs terminals. */
  readonly handOf: ((name: string) => Promise<TerminalHand | undefined>) | undefined;
}

/**
 * The ferret in whose terminal a call was typed, where no ferret is behind the call itself; `undefined` for a person. Nothing is done where nobody can
 * say for whom. Said by this computer's own token alone, which is what `fy` speaks with in a terminal: from a device, a warden or anybody else the word
 * is not read at all, so none of them makes a terminal look like a ferret's.
 */
export async function typedIn(call: CallContext, ports: TypedInPorts): Promise<string | undefined> {
  if (ferretOf(call) !== undefined || call.credential?.tokenClass !== 'admin') return undefined;
  const name = queryValue(call.request, TERMINAL_QUERY)?.trim() ?? '';
  const named = parseTerminalName(name);
  if (named?.daemon !== ports.daemonId) return undefined;
  if (isCommandName(named)) return named.owner;
  if (ports.handOf === undefined) return undefined;
  const hand = await ports.handOf(name).catch(() => {
    throw new NoEffectError(
      409,
      'Nothing was done: Ferretry could not look whose terminal this was typed in. Try again.',
      'terminal_unread',
    );
  });
  if (hand === undefined)
    throw new NoEffectError(
      409,
      'Nothing was done: Ferretry does not know the terminal this was typed in any more, so it cannot tell for whom. Open a new terminal in Ferretry, or one outside it, and do it there.',
      'terminal_unknown',
    );
  return hand.by === 'ferret' ? hand.ferret : undefined;
}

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
 * from there is that ferret's, so a start in it is too (docs/pack-mode.md). `undefined` for a person. Nothing opens where nobody can say whose it is.
 */
export async function typedByFerret(call: CallContext, ports: TypedByPorts): Promise<string | undefined> {
  if (ferretOf(call) !== undefined) return undefined;
  const name = queryValue(call.request, TERMINAL_QUERY)?.trim() ?? '';
  const named = parseTerminalName(name);
  if (named?.daemon !== ports.daemonId) return undefined;
  if (isCommandName(named)) return named.owner;
  const hand = await ports.handOf(name);
  if (hand === undefined)
    throw new ApiError(
      409,
      'Nothing was opened: Ferretry does not know the terminal this was typed in any more, so it cannot tell whose it would be. Open a new terminal in Ferretry, or one outside it, and do it there.',
      'terminal_unknown',
    );
  return hand.by === 'ferret' ? hand.ferret : undefined;
}

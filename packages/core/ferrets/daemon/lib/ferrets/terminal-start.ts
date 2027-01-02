import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import {
  isCommandName,
  parseTerminalName,
  TERMINAL_OF_FERRET_CODE,
  TERMINAL_QUERY,
  type TerminalHand,
} from '../../../contract/index.ts';

interface TerminalStartPorts {
  /** The id of this Ferretry: the name of another one's terminal is no name here. */
  readonly daemonId: string;
  /** Whose hand the terminal or job of this name is in; the port is absent while nothing runs terminals. */
  readonly handOf: ((name: string) => Promise<TerminalHand | undefined>) | undefined;
  /** What a ferret is called, or `undefined` for one that is not in the records. */
  readonly nameOf: (ferret: string) => string | undefined;
}

/**
 * A START TYPED IN A TERMINAL IS THE START OF WHOEVER HOLDS THAT TERMINAL (docs/pack-mode.md). Asked only where no ferret is behind the call. A
 * person's terminal changes nothing, and neither does a name that is not of this Ferretry. A job is in the hand of whoever started it, and a command Ferretry runs for a ferret is that ferret's. In a ferret's the answer names the ferret and starts nothing: `fy` says so in one line and starts again as
 * that ferret, so it becomes its helper. A top-level start is a plain no here: only a ferret's own credential may ask the owner (docs/bypass.md), and
 * no terminal holds one.
 */
export async function refuseFerretsTerminal(
  call: Pick<CallContext, 'request'>,
  topLevel: boolean,
  ports: TerminalStartPorts,
): Promise<void> {
  const name = call.request.query.get(TERMINAL_QUERY)?.[0]?.trim() ?? '';
  const named = parseTerminalName(name);
  if (named?.daemon !== ports.daemonId) return;
  const its = isCommandName(named);
  // Nothing runs terminals: nobody to ask about one. A command names its ferret itself.
  if (!its && ports.handOf === undefined) return;
  const what = its ? 'command' : named.job ? 'job' : 'terminal';
  const hand: TerminalHand | undefined = its
    ? { by: 'ferret', ferret: named.owner }
    : await ports.handOf?.(name).catch(() => {
        throw new ApiError(
          409,
          `Nothing was started: Ferretry could not look whose ${what} this is. Try again.`,
          'terminal_unread',
        );
      });
  if (hand?.by === 'person') return;
  const called = hand === undefined ? undefined : ports.nameOf(hand.ferret);
  // Nothing starts where nobody can say whose start it is.
  if (hand === undefined || called === undefined)
    throw new ApiError(
      409,
      `Nothing was started: Ferretry does not know this ${what} any more, so it cannot tell whose start this is. Open a new terminal in Ferretry, or one outside it, and start it there.`,
      'terminal_unknown',
    );
  if (topLevel)
    throw new ApiError(
      403,
      `Nothing was started: this ${what} is ${called}'s, a ferret, and a top-level ferret needs the owner's yes. ${called} asks for it from its own shell, not from a terminal or a job: fy new --top-level --why "<one sentence>" "<brief>". A person starts one in a terminal they opened.`,
      'terminal_top_level',
    );
  throw new ApiError(
    409,
    `This ${what} is ${called}'s, a ferret: what starts here is ${called}'s helper. For one of your own, use a terminal you opened.`,
    TERMINAL_OF_FERRET_CODE,
    undefined,
    { ferret: hand.ferret },
  );
}

import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { TERMINAL_OF_FERRET_CODE, TERMINAL_QUERY, type TerminalHand } from '../../../contract/index.ts';

/** A name that no terminal this machine knows has: nothing starts, for nobody can say whose start it is. */
const UNKNOWN_TERMINAL =
  'Nothing was started: Ferretry does not know this terminal any more, so it cannot tell whose start this is. Open a new terminal and start it there.';

interface TerminalStartPorts {
  /** Whose hand the terminal of this name is in; the port is absent while nothing runs terminals. */
  readonly handOf: ((name: string) => Promise<TerminalHand | undefined>) | undefined;
  /** What a ferret is called, or `undefined` for one that is not in the records. */
  readonly nameOf: (ferret: string) => string | undefined;
}

/**
 * A START TYPED IN A TERMINAL IS THE START OF WHOEVER HOLDS THAT TERMINAL (docs/pack-mode.md). Asked only where no ferret is behind the call. A
 * person's terminal changes nothing. In a ferret's the answer names the ferret and starts nothing: `fy` says so in one line and starts again as
 * that ferret, so it becomes its helper. A top-level start is a plain no here: only a ferret's own credential may ask the owner (docs/bypass.md), and
 * no terminal holds one.
 */
export async function refuseFerretsTerminal(
  call: Pick<CallContext, 'request'>,
  topLevel: boolean,
  ports: TerminalStartPorts,
): Promise<void> {
  const name = call.request.query.get(TERMINAL_QUERY)?.[0]?.trim() ?? '';
  if (name === '' || ports.handOf === undefined) return;
  const hand = await ports.handOf(name).catch((): undefined => undefined);
  if (hand?.by === 'person') return;
  const called = hand === undefined ? undefined : ports.nameOf(hand.ferret);
  if (hand === undefined || called === undefined) throw new ApiError(409, UNKNOWN_TERMINAL, 'terminal_unknown');
  if (topLevel)
    throw new ApiError(
      403,
      `Nothing was started: this terminal is ${called}'s, a ferret, and a top-level ferret needs the owner's yes. ${called} asks for it from its own shell, not from a terminal: fy new --top-level --why "<one sentence>" "<brief>". A person starts one in a terminal they opened.`,
      'terminal_top_level',
    );
  throw new ApiError(
    409,
    `This terminal is ${called}'s, a ferret: what starts here is ${called}'s helper. For one of your own, use a terminal you opened.`,
    TERMINAL_OF_FERRET_CODE,
    undefined,
    { ferret: hand.ferret },
  );
}

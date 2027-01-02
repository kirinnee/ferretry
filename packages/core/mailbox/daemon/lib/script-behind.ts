import { type CallContext, queryValue } from '@ferretry/kernel/contract';
import { UNATTENDED_QUERY } from '../../contract/index.ts';
import type { ScriptOf } from './delivery/mounts/session-send.ts';

interface ScriptBehindPorts {
  /** The ferret in whose terminal or job the call was made; `undefined` for a person's, and while nobody can say. */
  readonly typedIn: (call: CallContext) => Promise<string | undefined>;
  /** What a ferret is called; `undefined` for one that is not in the records. */
  readonly nameOf: (ferret: string) => Promise<string | undefined>;
}

/**
 * Whose script sent this, for a send no ferret's own credential made. What runs in a ferret's terminal or job is that ferret's, and what `fy` sends with no
 * terminal of its own is nobody's. Asked of this computer's own token alone: a person at their phone or browser types. NOTHING IS REFUSED HERE: where
 * nobody can say whose terminal it is, the message goes as it always did, and only what `fy` says of itself counts.
 */
export const scriptBehind =
  (ports: ScriptBehindPorts): ScriptOf =>
  async call => {
    if (call.credential?.tokenClass !== 'admin') return undefined;
    const ferret = await ports.typedIn(call).catch(() => undefined);
    if (ferret !== undefined) return { name: (await ports.nameOf(ferret).catch(() => undefined)) ?? ferret };
    return queryValue(call.request, UNATTENDED_QUERY) === '1' ? {} : undefined;
  };

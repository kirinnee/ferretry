/**
 * The one quiet fact a computer's first page says about how this device reaches it, in plain words. It reads what the
 * router measured and what the reconnect loop knows (the same two the Connection card reads), and says nothing until a
 * carrier has been measured: "not known yet" is never worded as a connection.
 */
import type { ConnectionChoice } from '../../lib/connection.ts';
import type { ConnectionHealthState } from '../../lib/connection-health.ts';
import { NOT_CONNECTED_LABEL } from '../carrier/active-carrier-card.tsx';
import { stallCopy } from './connection-copy.ts';

export interface ConnectionFootFact {
  readonly tone: 'ok' | 'warn';
  readonly words: string;
}

export function connectionFootFact(input: {
  /** What the router measured for this machine, or `undefined` before anything has been carried. */
  readonly choice: ConnectionChoice | undefined;
  readonly health: ConnectionHealthState | undefined;
  /** Said while the paired direct address stands in for an unreachable relay. */
  readonly relayFallback: string | undefined;
}): ConnectionFootFact | undefined {
  const { choice, health, relayFallback } = input;
  // The outage outranks any measured carrier: the router's answer is the LAST one that won.
  if (health?.kind === 'reconnecting')
    return { tone: 'warn', words: `${stallCopy(health.cause, 'This computer').heading}; reconnecting` };
  if (choice === undefined) return undefined;
  if (!choice.ok) return { tone: 'warn', words: NOT_CONNECTED_LABEL };
  if (relayFallback !== undefined) return { tone: 'warn', words: relayFallback };
  switch (choice.method.kind) {
    case 'tunnel':
      return { tone: 'ok', words: 'Connected through the Cloudflare tunnel' };
    case 'relay':
      return { tone: 'ok', words: 'Connected through the relay' };
    case 'direct':
    case 'webrtc':
      return { tone: 'ok', words: 'Connected directly' };
  }
}

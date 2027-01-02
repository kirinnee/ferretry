import type { PeerEnvelope } from '@ferretry/core-mailbox/contract';
import { readUserMessage, unwrapPastedContent } from './user-message.ts';

/**
 * A message that came from another SESSION rather than from the human.
 *
 * The daemon prepends an attribution banner to peer messages because the
 * harness only ever reads message TEXT. In the browser that banner is redundant
 * chrome — the page can render a proper sender chip instead — so it is parsed
 * off here and the remaining prose is what gets shown. The banner's format is
 * the protocol's (`parsePeerEnvelope`), beside the daemon's writer of it.
 */
export type PeerFrom = PeerEnvelope;

export interface PeerMessage {
  /** Null when a human sent this. */
  readonly from: PeerFrom | null;
  /** The message without its banner or the line of one nobody typed, and without any paste wrapping the harness added. */
  readonly body: string;
}

/**
 * Splits a message into its sender and body. A paste block the harness wrapped it in is taken off
 * first, which is what lets a Claude transcript's peer message be recognised at all.
 *
 * A COMBINED delivery is several messages; this answers its FIRST, which is the one the send ledger's
 * single row (the oldest member's) stands for. The rest are read with `readUserMessage`.
 */
export const peerFrom = (text: string): PeerMessage => {
  const message = readUserMessage(text);
  if (message.kind === 'peer') return { from: message.from, body: message.body };
  if (message.kind === 'automatic') return { from: null, body: message.body };
  const first = message.kind === 'combined' ? message.parts[0] : undefined;
  if (first !== undefined) return first;
  return { from: null, body: unwrapPastedContent(text) };
};

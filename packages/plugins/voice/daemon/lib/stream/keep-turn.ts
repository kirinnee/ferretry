import type { DeliverHost } from './deliver.ts';

/**
 * The phone stopped answering at send time, so the turn was cancelled: its words are KEPT (10 minutes, this device, this
 * ferret) and offered back with Send / Drop; NEVER sent from here. A turn over the 4 KiB cap is not kept (half a message
 * offered for Send would be worse than a lost one) and the phone's "not sent" sentence says so as before.
 */
export function keepTurn(host: DeliverHost, text: string, turn: number): void {
  const ferretId = host.ferretId();
  if (host.ended() || ferretId === undefined || host.parts.kept === undefined) return;
  const kept = host.parts.kept.keep(ferretId, {
    streamId: host.parts.streamId,
    turn,
    words: text,
    session: host.announcer.sessionId(),
  });
  host.parts.log.info('voice.stream.kept', { stream: host.parts.streamId, turn, kept });
}

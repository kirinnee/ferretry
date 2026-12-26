/**
 * A WebRTC dialer scripted at its own seam (`WebRtcDialer.dial`): its channel is a socket to a scripted host that opens a real
 * kernel link on the `webrtc` carrier, so a session really runs over it.
 */
import { createBrowserRelayDial, type RelayCarrierSocket } from '../../app/adapters/browser-relay-dial.ts';
import type { WebRtcAttempt } from '../../app/lib/webrtc-carrier.ts';
import type { BrowserNetwork, HandTimers } from './browser-network.ts';

export const PEER_HOST = 'webrtc-peer.example';
const NO_PATH = 'no direct path found in 8 s — this network may block peer-to-peer connections';

export type Behaviour = 'carries' | 'fails' | 'needs-introducer';

/** A dialer scripted at its own seam; what it dialled and released is kept. */
export function scriptedDialer(network: Pick<BrowserNetwork, 'openSocket'>, timers: HandTimers, behaviour: Behaviour) {
  const attempts: WebRtcAttempt[] = [];
  const channels: RelayCarrierSocket[] = [];
  const released: string[] = [];
  const dial = async (attempt: WebRtcAttempt): Promise<RelayCarrierSocket> => {
    attempts.push(attempt);
    if (behaviour === 'fails') throw new Error(NO_PATH);
    if (behaviour === 'needs-introducer') await attempt.request('/v1/webrtc/offer', { method: 'POST' });
    const channel = createBrowserRelayDial({ openSocket: network.openSocket, after: timers.after })(
      `wss://${PEER_HOST}/v1/rendezvous/${attempt.daemon.daemonId}/client`,
    );
    channels.push(channel);
    return channel;
  };
  return {
    dialer: { dial, release: (daemonId: string) => void released.push(daemonId) },
    attempts,
    channels,
    released,
  };
}

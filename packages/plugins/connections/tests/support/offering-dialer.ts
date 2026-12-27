/** The browser's own `WebRtcDialer` over a peer that gathers at once and never connects: only its offers matter. */
import { WebRtcDialer } from '../../app/lib/webrtc-carrier.ts';

export function offeringDialer() {
  let peers = 0;
  const dialer = new WebRtcDialer({
    iceServers: [],
    timers: { setTimeout: () => 0, clearTimeout: () => undefined, now: () => 0 },
    createPeer: () => {
      peers += 1;
      const peer = {
        connectionState: 'new',
        iceGatheringState: 'new',
        localDescription: null as { sdp: string } | null,
        onicecandidate: null as ((event: { readonly candidate: null }) => void) | null,
        onicegatheringstatechange: null,
        onconnectionstatechange: null,
        createDataChannel: () => ({ readyState: 'connecting', binaryType: '', send() {}, close() {} }),
        createOffer: async () => ({ type: 'offer', sdp: 'browser offer' }),
        setLocalDescription: async () => {
          peer.localDescription = { sdp: 'browser offer' };
          peer.onicecandidate?.({ candidate: null });
        },
        setRemoteDescription: async () => undefined,
        getStats: async () => [],
        close() {},
      };
      return peer as never;
    },
  });
  /** `tried`: how often a session began at WebRTC. */
  return { dialer, tried: () => peers };
}

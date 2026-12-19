import type { LoopbackPeer, PeerFactory } from '../../../app/lib/stream/reply-loopback.ts';

/** A fake in-page peer-connection pair. The test decides when (and whether) the pair connects. */
export const loopbackRig = (
  over: { autoConnect?: boolean; refuse?: boolean; stats?: Record<string, unknown>[] } = {},
) => {
  const log = { created: 0, closed: 0, tracks: [] as unknown[], iceServers: [] as unknown[], candidates: 0 };
  const remote = { id: 'remote-stream' };
  const peers: FakePeer[] = [];
  class FakePeer implements LoopbackPeer {
    connectionState = 'new';
    localDescription: unknown = null;
    onconnectionstatechange: (() => void) | null = null;
    onicecandidate: ((event: { readonly candidate: unknown }) => void) | null = null;
    ontrack: ((event: { readonly streams: readonly unknown[] }) => void) | null = null;
    closed = false;
    addTrack(track: unknown): unknown {
      log.tracks.push(track);
      return {};
    }
    async createOffer() {
      return { type: 'offer', sdp: 'o' };
    }
    async createAnswer() {
      return { type: 'answer', sdp: 'a' };
    }
    async setLocalDescription(description?: unknown): Promise<void> {
      if (over.refuse === true) throw new Error('refused');
      this.localDescription = description;
    }
    async setRemoteDescription(description: unknown): Promise<void> {
      // The sender getting the answer is the last step: the pair may connect now.
      if ((description as { type?: string } | undefined)?.type === 'answer' && over.autoConnect !== false)
        connect(peers.indexOf(this) - (peers.indexOf(this) % 2));
    }
    async addIceCandidate(): Promise<void> {
      log.candidates += 1;
    }
    getStats = async () => ({
      forEach: (each: (report: Record<string, unknown>) => void) => (over.stats ?? []).forEach(each),
    });
    close(): void {
      if (this.closed) return;
      this.closed = true;
      log.closed += 1;
      this.connectionState = 'closed';
    }
    state(next: string): void {
      this.connectionState = next;
      this.onconnectionstatechange?.();
    }
  }
  const connect = (first: number = peers.length - 2): void => {
    const a = peers[first];
    const b = peers[first + 1];
    if (a === undefined || b === undefined) return;
    b.ontrack?.({ streams: [remote] });
    a.state('connected');
    b.state('connected');
  };
  const factory: PeerFactory = () => {
    log.created += 1;
    const peer = new FakePeer();
    peers.push(peer);
    return peer;
  };
  return {
    log,
    remote,
    peers,
    factory,
    /** The newest pair connects now (when `autoConnect` is false). */
    connect,
    /** A track the sender can add. */
    stream: { getAudioTracks: () => [{ id: 'track' }] },
    silent: { getAudioTracks: () => [] as unknown[] },
  };
};

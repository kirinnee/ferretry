/**
 * THE REPLY'S LOCAL LOOPBACK (voice stack report, "C. My pick" item 2). The reply voice goes MediaStreamDestination -> peer
 * connection A -> peer connection B, both in THIS page -> B's remote track, which the one `<audio>` element plays. A browser's
 * echo canceller references what a WebRTC remote track plays on every one of its modes (Android's platform canceller, Chrome-wide
 * on desktop, the peer-connection canceller on a phone with no hardware one) and the iOS voice unit does too; a plain
 * `srcObject` stream is referenced on only some of them (measured: with Chrome-wide cancellation off it was the ONLY path cancelled).
 *
 * NOTHING LEAVES THE PAGE. No ICE servers (so no STUN, no TURN) and the two ends hand each other their descriptions in memory:
 * only host candidates, never the daemon, never the relay. The cost is an Opus encode and decode and a jitter buffer, so the
 * sound is heard {@link LoopbackConnection.delayS} later than the output context's own clock says; the output folds that into the
 * clock it publishes (`media-output.ts`), so the word clock, the captions and the echo timeline stay where the person hears them.
 *
 * Everything the browser gives comes through {@link PeerFactory}, so a suite stands in a fake pair.
 */

/** The slice of an RTCPeerConnection this uses. */
export interface LoopbackPeer {
  readonly connectionState: string;
  readonly localDescription: unknown;
  onconnectionstatechange: (() => void) | null;
  onicecandidate: ((event: { readonly candidate: unknown }) => void) | null;
  ontrack: ((event: { readonly streams: readonly unknown[] }) => void) | null;
  addTrack(track: unknown, stream: unknown): unknown;
  createOffer(): Promise<{ readonly type: string; readonly sdp?: string }>;
  createAnswer(): Promise<{ readonly type: string; readonly sdp?: string }>;
  setLocalDescription(description?: unknown): Promise<void>;
  setRemoteDescription(description: unknown): Promise<void>;
  addIceCandidate(candidate: unknown): Promise<void>;
  /** Where the receiver's jitter-buffer figures are (the delay the sound really gained); absent, the nominal delay stands. */
  getStats?(): Promise<{ forEach(each: (report: Record<string, unknown>) => void): void }>;
  close(): void;
}

/** The slice of a MediaStream the sending end needs: its audio tracks. */
export interface LoopbackStream {
  getAudioTracks(): readonly unknown[];
}

/** Makes one peer connection with NO ICE servers. */
export type PeerFactory = () => LoopbackPeer;

export interface LoopbackConnection {
  /** The stream B received: what the `<audio>` element plays. */
  readonly remote: unknown;
  /** Seconds the loopback adds between the output context's clock and the speaker: nominal at first, then what the receiver reports. */
  delayS(): number;
  /** Calls `listener` once if the connection is lost (failed, disconnected or closed) after it was up. Returns the call that stops listening. */
  onLost(listener: () => void): () => void;
  /** Closes both ends. Safe to call twice. */
  close(): void;
}

/** Why a loopback could not be made. A code, never a message. */
type LoopbackFailure = 'loopback-timeout' | 'loopback-no-track' | 'loopback-refused' | 'loopback-cancelled';

/** One attempt to connect: its result, and a handle that gives it up (closes whatever it made) at once. */
export type LoopbackAttempt = Promise<LoopbackConnection> & {
  /** Closes both ends now and rejects the result with `loopback-cancelled`. A no-op once the attempt has settled; close the connection itself then. */
  cancel(): void;
};

/**
 * What the loopback adds before the stats say better. Measured in Chrome (the PR body has the numbers): the sound arrives a median
 * 96 ms later (85-104 ms) while the receiver's own stats said 77 ms, so the stats are read plus {@link FIXED_S}.
 */
export const NOMINAL_DELAY_S = 0.1;
/** How long a connection may take before the output stays on the direct path for this start. */
export const CONNECT_DEADLINE_MS = 3000;
/** How often the receiver's jitter-buffer delay is read once connected. */
const STATS_EVERY_MS = 1000;
/** What the receiver's jitter-buffer figures leave out: one Opus packet, the encoder's look-ahead and the playout hop (measured, ~40 ms). */
const FIXED_S = 0.04;

/** The delay the receiver reports: its mean jitter-buffer time plus one packet; `undefined` before it has emitted a sample. */
function delayFromStats(reports: readonly Record<string, unknown>[]): number | undefined {
  for (const report of reports) {
    if (report['type'] !== 'inbound-rtp' || report['kind'] !== 'audio') continue;
    const total = report['jitterBufferDelay'];
    const emitted = report['jitterBufferEmittedCount'];
    if (typeof total === 'number' && typeof emitted === 'number' && emitted > 0)
      return Math.max(0, Math.min(0.5, total / emitted + FIXED_S));
  }
  return undefined;
}

/**
 * Connects A to B in memory and resolves when B has a remote track and the pair reports `connected`; rejects with a
 * {@link LoopbackFailure} when anything refuses or the deadline passes. Whatever it made is closed on a rejection.
 */
export function openLoopback(
  stream: LoopbackStream,
  makePeer: PeerFactory,
  deadlineMs: number = CONNECT_DEADLINE_MS,
): LoopbackAttempt {
  let cancel = (): void => undefined;
  const attempt = new Promise<LoopbackConnection>((resolve, reject: (reason: LoopbackFailure) => void) => {
    let a: LoopbackPeer | undefined;
    let b: LoopbackPeer | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let statsTimer: ReturnType<typeof setInterval> | undefined;
    let remote: unknown;
    let settled = false;
    let up = false;
    let delay = NOMINAL_DELAY_S;
    const lost = new Set<() => void>();
    const closeBoth = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      if (statsTimer !== undefined) clearInterval(statsTimer);
      timer = undefined;
      statsTimer = undefined;
      const ends = [a, b];
      a = undefined;
      b = undefined;
      for (const end of ends) {
        if (end === undefined) continue;
        end.onconnectionstatechange = null;
        end.onicecandidate = null;
        end.ontrack = null;
        try {
          end.close();
        } catch {
          // Closing an end that is already closed is not news.
        }
      }
    };
    const fail = (reason: LoopbackFailure): void => {
      if (settled) {
        return;
      }
      settled = true;
      closeBoth();
      reject(reason);
    };
    cancel = () => fail('loopback-cancelled');
    const checkUp = (): void => {
      if (settled || remote === undefined || a?.connectionState !== 'connected' || b?.connectionState !== 'connected')
        return;
      settled = true;
      up = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      const receiver = b;
      statsTimer = setInterval(() => {
        void receiver
          .getStats?.()
          .then(stats => {
            const reports: Record<string, unknown>[] = [];
            stats.forEach(report => {
              reports.push(report);
            });
            delay = delayFromStats(reports) ?? delay;
          })
          .catch(() => undefined);
      }, STATS_EVERY_MS);
      resolve({
        remote,
        delayS: () => delay,
        onLost: listener => {
          lost.add(listener);
          return () => void lost.delete(listener);
        },
        close: () => {
          up = false;
          lost.clear();
          closeBoth();
        },
      });
    };
    const watch = (): void => {
      if (up) {
        // Either end going is the route going: the sender's state alone left a dead receiver playing nothing.
        const gone = (state: string | undefined): boolean =>
          state === 'failed' || state === 'disconnected' || state === 'closed';
        if (gone(a?.connectionState) || gone(b?.connectionState)) {
          const listeners = [...lost];
          lost.clear();
          for (const listener of listeners) listener();
        }
        return;
      }
      if (a?.connectionState === 'failed' || b?.connectionState === 'failed') fail('loopback-refused');
      else checkUp();
    };
    try {
      a = makePeer();
      b = makePeer();
      timer = setTimeout(() => fail('loopback-timeout'), deadlineMs);
      const sender = a;
      const receiver = b;
      sender.onicecandidate = event => {
        if (event.candidate !== null)
          void receiver.addIceCandidate(event.candidate).catch(() => fail('loopback-refused'));
      };
      receiver.onicecandidate = event => {
        if (event.candidate !== null)
          void sender.addIceCandidate(event.candidate).catch(() => fail('loopback-refused'));
      };
      receiver.ontrack = event => {
        remote = event.streams[0];
        if (remote === undefined) fail('loopback-no-track');
        else checkUp();
      };
      sender.onconnectionstatechange = watch;
      receiver.onconnectionstatechange = watch;
      const [track] = stream.getAudioTracks();
      if (track === undefined) {
        fail('loopback-no-track');
        return;
      }
      sender.addTrack(track, stream);
      void (async () => {
        await sender.setLocalDescription(await sender.createOffer());
        await receiver.setRemoteDescription(sender.localDescription ?? undefined);
        await receiver.setLocalDescription(await receiver.createAnswer());
        await sender.setRemoteDescription(receiver.localDescription ?? undefined);
      })().catch(() => fail('loopback-refused'));
    } catch {
      fail('loopback-refused');
    }
  });
  return Object.assign(attempt, { cancel: () => cancel() });
}

/** The browser's own pair: no ICE servers, so nothing is ever asked of a network server. */
export const browserPeerFactory: PeerFactory = () =>
  new RTCPeerConnection({ iceServers: [] }) as unknown as LoopbackPeer;

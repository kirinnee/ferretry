/**
 * The browser half of the WebRTC carrier, against a scripted peer connection and a manual clock.
 *
 * What a real data channel carries is proved by the daemon's two-peer integration test and the
 * real-browser journey; what is proved here is this module's own decisions — when it signals, how long
 * it waits and what it says when it gives up, that one negotiation serves every later session, and that
 * nothing reaches the session before the router is listening.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import {
  browserWebRtcDialer,
  OWN_TRAFFIC_BYTES,
  WEBRTC_CHANNEL_OPEN_DEADLINE_MS,
  WEBRTC_NO_PATH_REASON,
  WebRtcCarrier,
  type WebRtcDataChannelLike,
  WebRtcDialer,
  type WebRtcPeerLike,
  type WebRtcSignalOutcome,
  type WebRtcTimers,
  webrtcSignaller,
} from '../../../app/lib/webrtc-carrier.ts';
import { DEFAULT_WEBRTC_ICE_SERVERS } from '../../../contract/index.ts';
import { guarantee } from '../../support/guarantee.ts';

class ManualTimers implements WebRtcTimers {
  #now = 0;
  #next = 1;
  readonly #due = new Map<number, { readonly at: number; readonly action: () => void }>();

  setTimeout(action: () => void, milliseconds: number): unknown {
    const id = this.#next;
    this.#next += 1;
    this.#due.set(id, { at: this.#now + milliseconds, action });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#due.delete(handle as number);
  }

  now(): number {
    return this.#now;
  }

  /** Advance the clock, running every timer that comes due in order. */
  advance(milliseconds: number): void {
    const until = this.#now + milliseconds;
    for (;;) {
      const next = [...this.#due.entries()]
        .filter(([, timer]) => timer.at <= until)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined) break;
      this.#due.delete(next[0]);
      this.#now = next[1].at;
      next[1].action();
    }
    this.#now = until;
  }
}

class FakeChannel implements WebRtcDataChannelLike {
  readyState = 'connecting';
  binaryType = 'blob';
  bufferedAmount = 0;
  readonly sent: Array<ArrayBuffer | string> = [];
  closed = false;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;

  send(data: ArrayBuffer | string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.readyState = 'open';
    this.onopen?.();
  }
}

class FakePeer implements WebRtcPeerLike {
  connectionState = 'new';
  iceGatheringState = 'new';
  localDescription: { readonly sdp: string } | null = null;
  readonly channels: FakeChannel[] = [];
  readonly remote: string[] = [];
  closed = false;
  opensAtOnce = false;
  stats: Array<[string, unknown]> = [];
  onicecandidate: ((event: { readonly candidate: { readonly type?: string | null } | null }) => void) | null = null;
  onicegatheringstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;

  constructor(readonly iceServers: readonly { readonly urls: string }[]) {}

  readonly created: Array<{ readonly label: string; readonly init: unknown }> = [];

  createDataChannel(label: string, init: unknown): WebRtcDataChannelLike {
    this.created.push({ label, init });
    const channel = new FakeChannel();
    if (this.opensAtOnce) channel.readyState = 'open';
    this.channels.push(channel);
    return channel;
  }

  async createOffer(): Promise<{ readonly type: string; readonly sdp?: string }> {
    return { type: 'offer', sdp: 'browser offer' };
  }

  async setLocalDescription(description: { readonly type: string; readonly sdp?: string }): Promise<void> {
    this.localDescription = { sdp: description.sdp ?? '' };
  }

  async setRemoteDescription(description: { readonly type: 'answer'; readonly sdp: string }): Promise<void> {
    this.remote.push(description.sdp);
  }

  async getStats(): Promise<Iterable<[string, unknown]>> {
    return this.stats;
  }

  close(): void {
    this.closed = true;
  }

  gatherComplete(): void {
    this.iceGatheringState = 'complete';
    this.onicegatheringstatechange?.();
  }

  connect(): void {
    this.connectionState = 'connected';
    this.onconnectionstatechange?.();
    this.channels[0]?.open();
  }

  enter(state: string): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

interface Harness {
  readonly subject: WebRtcCarrier;
  readonly timers: ManualTimers;
  readonly peers: FakePeer[];
  readonly offers: string[];
  answer: (offer: string) => Promise<WebRtcSignalOutcome>;
}

function harness(): Harness {
  const timers = new ManualTimers();
  const peers: FakePeer[] = [];
  const offers: string[] = [];
  const built: Harness = {
    timers,
    peers,
    offers,
    answer: async () => ({ kind: 'answered', sdp: 'daemon answer' }),
    subject: new WebRtcCarrier({
      createPeer: configuration => {
        const peer = new FakePeer(configuration.iceServers);
        peers.push(peer);
        return peer;
      },
      signal: async offer => {
        offers.push(offer);
        return await built.answer(offer);
      },
      iceServers: ['stun:stun.cloudflare.com:3478'],
      timers,
    }),
  };
  return built;
}

/** Drive one negotiation to a connected peer, returning the dialled socket. */
async function connected(built: Harness, signal = new AbortController().signal) {
  const dial = built.subject.dial(signal);
  await settle();
  built.peers.at(-1)?.gatherComplete();
  await settle();
  built.peers.at(-1)?.connect();
  return await dial;
}

describe('the WebRTC carrier, browser side', () => {
  guarantee(
    ['R678'],
    'should negotiate once with the configured STUN servers, signalling the gathered offer',
    async () => {
      // Arrange
      const built = harness();

      // Act
      const socket = await connected(built);

      // Assert
      should(built.peers).have.length(1);
      should(built.peers[0]?.iceServers).deepEqual([{ urls: 'stun:stun.cloudflare.com:3478' }]);
      should(built.offers).deepEqual(['browser offer']);
      should(built.peers[0]?.remote).deepEqual(['daemon answer']);
      should(socket.onOpen).be.null();
    },
  );

  guarantee(
    ['R676'],
    'should signal at the first gathering bound — a grace after the first public address, or the cap',
    async () => {
      // Arrange
      const viaGrace = harness();
      const viaCap = harness();

      // Act
      void viaGrace.subject.dial(new AbortController().signal);
      void viaCap.subject.dial(new AbortController().signal);
      await settle();
      viaGrace.peers[0]?.onicecandidate?.({ candidate: { type: 'host' } });
      viaGrace.peers[0]?.onicecandidate?.({ candidate: { type: 'srflx' } });
      viaGrace.peers[0]?.onicecandidate?.({ candidate: { type: 'srflx' } });
      viaGrace.timers.advance(249);
      await settle();
      const beforeGrace = viaGrace.offers.length;
      viaGrace.timers.advance(1);
      viaCap.timers.advance(2_999);
      await settle();
      const beforeCap = viaCap.offers.length;
      viaCap.timers.advance(1);
      await settle();

      // Assert
      should([beforeGrace, viaGrace.offers.length]).deepEqual([0, 1]);
      should([beforeCap, viaCap.offers.length]).deepEqual([0, 1]);
    },
  );

  guarantee(
    ['R679'],
    'should open every session channel reliable and ordered, one session per channel, labelled for sessions',
    async () => {
      // Arrange
      const built = harness();
      await connected(built);
      const peer = built.peers[0];
      if (peer === undefined) throw new Error('no peer was negotiated');
      peer.opensAtOnce = true;

      // Act — a second session on the same connection opens its own channel.
      await built.subject.dial(new AbortController().signal);

      // Assert — both channels are exactly `{ ordered: true }`: no maxRetransmits and no maxPacketLifeTime, which is what
      // would make a channel unreliable — and one channel per session.
      should(peer.created).have.length(2);
      for (const channel of peer.created) {
        should(channel.label).equal('fy-session');
        should(channel.init).deepEqual({ ordered: true });
      }
      should(peer.channels).have.length(2);
    },
  );

  it('should hand back a channel that is already open on a connected peer without waiting for it to open', async () => {
    // Arrange
    const built = harness();
    await connected(built);
    const peer = built.peers[0];
    if (peer === undefined) throw new Error('no peer was negotiated');
    peer.opensAtOnce = true;

    // Act
    const second = await built.subject.dial(new AbortController().signal);

    // Assert
    should(built.peers).have.length(1);
    should(peer.channels).have.length(2);
    should(peer.channels[1]?.readyState).equal('open');
    should(peer.channels[1]?.onopen).be.null();
    should(peer.closed).be.false();
    should(second.onOpen).be.null();
  });

  it('should treat the end-of-candidates event as gathering complete', async () => {
    // Arrange
    const built = harness();

    // Act
    void built.subject.dial(new AbortController().signal);
    await settle();
    built.peers[0]?.onicecandidate?.({ candidate: null });
    await settle();

    // Assert
    should(built.offers).have.length(1);
  });

  guarantee(
    ['R677'],
    'should give up at the deadline with the sentence the walk shows, and close the peer',
    async () => {
      // Arrange
      const built = harness();
      const dial = built.subject.dial(new AbortController().signal);
      await settle();
      built.peers[0]?.gatherComplete();
      await settle();

      // Act
      built.timers.advance(8_000);

      // Assert
      await should(dial).be.rejectedWith(WEBRTC_NO_PATH_REASON);
      should(built.peers[0]?.closed).be.true();
    },
  );

  it('should reject with the daemon’s own sentence when it refuses the offer', async () => {
    // Arrange
    const built = harness();
    built.answer = async () => ({ kind: 'refused', reason: 'peer-to-peer connections are switched off' });

    // Act
    const dial = built.subject.dial(new AbortController().signal);
    await settle();
    built.peers[0]?.gatherComplete();

    // Assert
    await should(dial).be.rejectedWith('peer-to-peer connections are switched off');
    should(built.peers[0]?.closed).be.true();
  });

  it('should reject when the browser produced no offer', async () => {
    // Arrange
    const built = harness();
    const dial = built.subject.dial(new AbortController().signal);
    await settle();
    (built.peers[0] as FakePeer).localDescription = null;

    // Act
    built.peers[0]?.gatherComplete();

    // Assert
    await should(dial).be.rejectedWith('this browser produced no WebRTC offer');
  });

  it('should stop waiting when the attempt is cancelled', async () => {
    // Arrange
    const built = harness();
    const abort = new AbortController();
    const dial = built.subject.dial(abort.signal);
    await settle();
    built.peers[0]?.gatherComplete();
    await settle();

    // Act
    abort.abort();

    // Assert
    await should(dial).be.rejectedWith('the WebRTC attempt was cancelled');
  });

  it('should go on with a negotiation another dial still waits for when the first one is given up', async () => {
    // Arrange
    const built = harness();
    const abort = new AbortController();
    const first = built.subject.dial(abort.signal);
    const second = built.subject.dial(new AbortController().signal);
    await settle();

    // Act
    abort.abort();
    await should(first).be.rejectedWith('the WebRTC attempt was cancelled');
    built.peers[0]?.gatherComplete();
    await settle();
    built.peers[0]?.connect();
    await second;

    // Assert
    should(built.peers.map(peer => peer.closed)).deepEqual([false]);
    should(built.offers).have.length(1);
  });

  it('should start its own negotiation after one everybody gave up, and never keep the given-up one', async () => {
    // Arrange — given up in the very moment its channel opened.
    const built = harness();
    const abort = new AbortController();
    const first = built.subject.dial(abort.signal);
    await settle();
    built.peers[0]?.gatherComplete();
    await settle();
    built.peers[0]?.connect();

    // Act
    abort.abort();
    await should(first).be.rejectedWith('the WebRTC attempt was cancelled');
    await connected(built);

    // Assert
    should(built.peers.map(peer => peer.closed)).deepEqual([true, false]);
  });

  it('should give a running negotiation up when the connection is closed', async () => {
    // Arrange
    const built = harness();
    const dial = built.subject.dial(new AbortController().signal);
    await settle();
    built.peers[0]?.gatherComplete();
    await settle();

    // Act
    built.subject.close();

    // Assert
    await should(dial).be.rejectedWith('the WebRTC attempt was cancelled');
    should(built.peers[0]?.closed).be.true();
  });

  it('should keep a connection that was heard while one more channel would not open', async () => {
    // Arrange — a slow line: the new channel waits, the session beside it still hears the daemon.
    const built = harness();
    await connected(built);
    const slow = built.subject.dial(new AbortController().signal);

    // Act
    built.peers[0]?.channels[0]?.onmessage?.({ data: 'fy-pong' });
    built.timers.advance(WEBRTC_CHANNEL_OPEN_DEADLINE_MS);

    // Assert
    await should(slow).be.rejectedWith('the peer-to-peer connection was too slow to open another channel');
    should(built.peers.map(peer => peer.closed)).deepEqual([false]);
    should(built.peers[0]?.channels.map(channel => channel.closed)).deepEqual([false, true]);
  });

  it('should open every later session as a new channel on the same connection, with no signalling', async () => {
    // Arrange
    const built = harness();
    await connected(built);

    // Act
    const second = built.subject.dial(new AbortController().signal);
    built.peers[0]?.channels[1]?.open();
    await second;

    // Assert
    should(built.peers).have.length(1);
    should(built.offers).have.length(1);
    should(built.peers[0]?.channels).have.length(2);
  });

  it('should keep a message that arrived in the same turn as its channel opened (measured in Chrome)', async () => {
    // Arrange — on a connected peer the daemon's `ready` can land in the very task that opens the channel.
    const built = harness();
    await connected(built);
    const second = built.subject.dial(new AbortController().signal);
    const channel = built.peers[0]?.channels[1] as FakeChannel;
    const ready = new Uint8Array([0xfe, 1]).buffer;

    // Act
    channel.open();
    channel.onmessage?.({ data: ready });
    const socket = await second;
    const events: string[] = [];
    socket.onOpen = () => events.push('open');
    socket.onBinary = bytes => events.push(`bytes ${[...bytes].join(',')}`);
    built.timers.advance(0);

    // Assert
    should(events).deepEqual(['open', 'bytes 254,1']);
  });

  it('should share one negotiation between dials that arrive together', async () => {
    // Arrange
    const built = harness();
    const first = built.subject.dial(new AbortController().signal);
    const second = built.subject.dial(new AbortController().signal);
    await settle();
    built.peers[0]?.gatherComplete();
    await settle();
    built.peers[0]?.connect();
    await settle();
    built.peers[0]?.channels[1]?.open();

    // Act
    await Promise.all([first, second]);

    // Assert
    should(built.peers).have.length(1);
    should(built.offers).have.length(1);
    should(built.peers[0]?.channels).have.length(2);
  });

  it('should drop a connection that cannot open a channel in time, so the next dial negotiates afresh', async () => {
    // Arrange — a phone that changed networks: the connection still reads connected, and is not.
    const built = harness();
    await connected(built);
    const stalled = built.subject.dial(new AbortController().signal);

    // Act
    built.timers.advance(WEBRTC_CHANNEL_OPEN_DEADLINE_MS);
    await should(stalled).be.rejectedWith('the peer-to-peer connection stopped answering');
    await connected(built);

    // Assert
    should(built.peers.map(peer => peer.closed)).deepEqual([true, false]);
    should(built.offers).have.length(2);
  });

  /** One ping on a connected session's channel, answered after `ms`. */
  const answeredAfter = async (built: Harness, ms: number) => {
    const socket = await connected(built);
    socket.sendText('fy-ping');
    built.timers.advance(ms);
    built.peers[0]?.channels[0]?.onmessage?.({ data: 'fy-pong' });
    return socket;
  };

  it.each([
    ['a line whose pongs take 2 s keeps its connection, only the channel is given up', 2_000, false],
    ['a pong that a sleeping page kept for a minute says nothing about the line', 60_000, true],
  ])('when a channel does not open in time, %s', async (_name, pongMs, closed) => {
    // Arrange
    const built = harness();
    await answeredAfter(built, pongMs);
    const stalled = built.subject.dial(new AbortController().signal);

    // Act
    built.timers.advance(WEBRTC_CHANNEL_OPEN_DEADLINE_MS);
    await should(stalled).be.rejected();

    // Assert
    should(built.peers[0]?.closed).equal(closed);
  });

  /** Chrome over a path that died: every new channel says it is open at once, and nothing is ever heard. */
  const died = async (built: Harness) => {
    const socket = await connected(built);
    built.timers.advance(0);
    built.peers[0]?.channels[0]?.onmessage?.({ data: 'ready' });
    (built.peers[0] as FakePeer).opensAtOnce = true;
    return socket;
  };

  it('should drop a silent connection with the first session that ends for want of a pong, though its close code says nothing', async () => {
    // Arrange — another address the browser does not name: it still reads connected.
    const built = harness();
    const socket = await died(built);
    const other = await built.subject.dial(new AbortController().signal);
    built.peers[0]?.channels[1]?.onmessage?.({ data: 'fy-pong' });
    const ends: string[] = [];
    other.onClose = (_code, reason) => ends.push(reason);

    // Act — both are asked; the first gives up at its deadline.
    socket.sendText('fy-ping');
    other.sendText('fy-ping');
    built.timers.advance(5_000);
    should(built.peers[0]?.closed).be.false();
    socket.close(1000, 'no heartbeat');

    // Assert
    should(built.peers[0]?.closed).be.true();
    // The other session hears it at once (the browser tells the channels of a connection it closes nothing).
    should(ends).deepEqual(['the peer-to-peer channel closed']);
    await connected(built);
    // It is over: nothing it still does touches the new connection.
    other.sendText('fy-ping');
    built.timers.advance(5_000);
    other.close(1000, 'late');
    should(built.peers.map(peer => peer.closed)).deepEqual([true, false]);
  });

  it('should not keep a dead connection for dials that are each given up after a second', async () => {
    // Arrange
    const built = harness();
    (await died(built)).close(1000, 'left');

    // Act
    for (let dial = 0; dial < 4; dial += 1) {
      const socket = await built.subject.dial(new AbortController().signal);
      built.timers.advance(1_000);
      should(built.peers[0]?.closed).be.false();
      socket.close(1000, 'another way answered first');
    }

    // Assert — the four seconds count from the first of them.
    should(built.peers[0]?.closed).be.true();
    should(built.peers).have.length(1);
  });

  it('should count dials given up before their channel opened the same way', async () => {
    // Arrange
    const built = harness();
    (await connected(built)).close(1000, 'left');

    // Act
    for (let dial = 0; dial < 4; dial += 1) {
      const abort = new AbortController();
      const left = built.subject.dial(abort.signal);
      built.timers.advance(1_000);
      abort.abort();
      await should(left).be.rejectedWith('the WebRTC attempt was cancelled');
    }

    // Assert
    should(built.peers[0]?.closed).be.true();
  });

  it('should leave a slow line alone when a session is left with its ping open, unless it was the last one', async () => {
    // Arrange — the pong takes longer than 4 s, and the person leaves a page meanwhile.
    const built = harness();
    const page = await died(built);
    const chat = await built.subject.dial(new AbortController().signal);

    // Act
    page.sendText('fy-ping');
    chat.sendText('fy-ping');
    built.timers.advance(4_000);
    page.close(1000, 'left');
    const beside = built.peers[0]?.closed;
    chat.close(1000, 'left');

    // Assert
    should(beside).be.false();
    should(built.peers[0]?.closed).be.true();
  });

  it('should not count a dial given up before its answer against the sessions that stay', async () => {
    // Arrange
    const built = harness();
    await died(built);
    const page = await built.subject.dial(new AbortController().signal);
    const abort = new AbortController();
    (built.peers[0] as FakePeer).opensAtOnce = false;
    const given = built.subject.dial(abort.signal);

    // Act
    abort.abort();
    await should(given).be.rejectedWith('the WebRTC attempt was cancelled');
    built.timers.advance(4_000);
    page.close(1000, 'left');

    // Assert — the first session is still on it.
    should(built.peers[0]?.closed).be.false();
  });

  it('should wait as long as the slowest pong of the line says before a session that waited in vain drops the connection', async () => {
    // Arrange — a phone in a train: the pong took 2 s, so 10 s of silence are nothing.
    const built = harness();
    const socket = await died(built);
    const next = await built.subject.dial(new AbortController().signal);
    await built.subject.dial(new AbortController().signal);
    socket.sendText('fy-ping');
    built.timers.advance(2_000);
    built.peers[0]?.channels[0]?.onmessage?.({ data: 'fy-pong' });

    // Act
    socket.sendText('fy-ping');
    built.timers.advance(9_900);
    next.close(1000, 'no session');
    const patient = built.peers[0]?.closed;
    built.timers.advance(200);
    socket.close(1000, 'no heartbeat');

    // Assert — another session is still on it.
    should(patient).be.false();
    should(built.peers[0]?.closed).be.true();
  });

  it('should drop a silent connection with a session the machine never began on it', async () => {
    // Arrange
    const built = harness();
    await died(built);
    const socket = await built.subject.dial(new AbortController().signal);

    // Act
    built.timers.advance(4_000);
    socket.close(1000, 'no session');

    // Assert
    should(built.peers[0]?.closed).be.true();
  });

  it('should count the first words of a new channel as heard, though its session has not taken it over', async () => {
    // Arrange
    const built = harness();
    const socket = await died(built);
    socket.sendText('fy-ping');
    const dialled = built.subject.dial(new AbortController().signal);
    built.peers[0]?.channels[1]?.onmessage?.({ data: 'ready' });
    const other = await dialled;

    // Act
    socket.close(1000, 'no heartbeat');
    other.close(1000, 'no session');

    // Assert
    should(built.peers[0]?.closed).be.false();
  });

  it('should keep a connection that is heard while one session on it ends unanswered, and one that only waits for a slow request', async () => {
    // Arrange
    const built = harness();
    const socket = await died(built);
    const slow = await built.subject.dial(new AbortController().signal);

    // Act — the slow session is never answered, the other one is heard every two seconds.
    for (let round = 0; round < 5; round += 1) {
      slow.sendText('fy-ping');
      built.timers.advance(2_000);
      built.peers[0]?.channels[0]?.onmessage?.({ data: 'fy-pong' });
    }
    slow.close(1000, 'no heartbeat');
    // A request that takes long is no question the daemon answers at once.
    socket.send(new Uint8Array([1]));
    built.timers.advance(9_000);
    (await built.subject.dial(new AbortController().signal)).close(1000, 'left');

    // Assert
    should(built.peers[0]?.closed).be.false();
  });

  it.each(['failed', 'closed'])('should forget a connection that %s, and renegotiate on the next dial', async state => {
    // Arrange
    const built = harness();
    await connected(built);

    // Act
    built.peers[0]?.enter('disconnected');
    built.peers[0]?.enter(state);
    await connected(built);

    // Assert
    should(built.peers).have.length(2);
    should(built.peers[0]?.closed).be.true();
  });

  it('should announce the socket only after the dial resolved, holding what arrived before', async () => {
    // Arrange
    const built = harness();
    const socket = await connected(built);
    const channel = built.peers[0]?.channels[0] as FakeChannel;
    const events: string[] = [];
    channel.onmessage?.({ data: new Uint8Array([7]).buffer });
    channel.onmessage?.({ data: 'fy-ping' });
    socket.onOpen = () => events.push('open');
    socket.onBinary = bytes => events.push(`bytes ${[...bytes].join(',')}`);
    socket.onText = text => events.push(`text ${text}`);

    // Act
    built.timers.advance(0);
    channel.onmessage?.({ data: 'fy-pong' });

    // Assert
    should(events).deepEqual(['open', 'bytes 7', 'text fy-ping', 'text fy-pong']);
    should(channel.binaryType).equal('arraybuffer');
  });

  it('should send frames on their own buffer and text as text, and stop once closed', async () => {
    // Arrange
    const built = harness();
    const socket = await connected(built);
    const channel = built.peers[0]?.channels[0] as FakeChannel;
    const shared = new Uint8Array(new ArrayBuffer(8), 2, 3);

    // Act
    socket.send(shared);
    socket.sendText('fy-ping');
    socket.close(1000, 'done');
    socket.close(1000, 'again');
    socket.send(new Uint8Array(1));
    socket.sendText('after');

    // Assert
    should(channel.sent).have.length(2);
    should((channel.sent[0] as ArrayBuffer).byteLength).equal(3);
    should(channel.sent[1]).equal('fy-ping');
    should(channel.closed).be.true();
  });

  it('should report a channel the far side closed once, as an abnormal end with a readable reason', async () => {
    // Arrange
    const built = harness();
    const socket = await connected(built);
    const channel = built.peers[0]?.channels[0] as FakeChannel;
    const closes: Array<[number, string]> = [];
    socket.onClose = (code, reason) => closes.push([code, reason]);

    // Act
    channel.onclose?.();
    channel.onclose?.();

    // Assert
    should(closes).deepEqual([[1006, 'the peer-to-peer channel closed']]);
  });

  it('should close a channel that delivers a message of no type the protocol defines', async () => {
    // Arrange
    const built = harness();
    const socket = await connected(built);
    const channel = built.peers[0]?.channels[0] as FakeChannel;
    const closes: Array<[number, string]> = [];
    socket.onClose = (code, reason) => closes.push([code, reason]);
    built.timers.advance(0);

    // Act
    channel.onmessage?.({ data: new Blob(['x']) });
    channel.onclose?.();

    // Assert
    should(channel.closed).be.true();
    should(closes).deepEqual([[1006, 'the peer-to-peer channel delivered a message of an unknown type']]);
  });

  it('should not deliver held messages to a socket that closed before it was announced', async () => {
    // Arrange
    const built = harness();
    const socket = await connected(built);
    const channel = built.peers[0]?.channels[0] as FakeChannel;
    const texts: string[] = [];
    socket.onText = text => texts.push(text);
    channel.onmessage?.({ data: 'held' });

    // Act
    socket.close(1000, 'gone');
    built.timers.advance(0);

    // Assert
    should(texts).be.empty();
  });

  guarantee(
    ['R686'],
    'should measure the round trip of the nominated pair, else of any succeeded one, else nothing',
    async () => {
      // Arrange
      const built = harness();
      const none = await built.subject.rttMs();
      await connected(built);
      const peer = built.peers[0] as FakePeer;

      // Act
      peer.stats = [
        ['t', { type: 'transport' }],
        ['p1', { type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.0421 }],
      ];
      const anySucceeded = await built.subject.rttMs();
      peer.stats = [
        ['p0', { type: 'candidate-pair', state: 'in-progress', currentRoundTripTime: 0.5 }],
        ['p1', { type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.09 }],
        ['p2', { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.0184 }],
      ];
      const nominated = await built.subject.rttMs();
      peer.stats = [];
      const unmeasured = await built.subject.rttMs();

      // Assert
      should([none, anySucceeded, nominated, unmeasured]).deepEqual([undefined, 42, 18, undefined]);
    },
  );

  it('should read the path’s own loss from its connectivity checks, and say nothing without enough of them', async () => {
    // Arrange
    const built = harness();
    const none = await built.subject.lossPercent();
    await connected(built);
    const peer = built.peers[0] as FakePeer;

    // Act
    peer.stats = [
      ['p', { type: 'candidate-pair', state: 'succeeded', nominated: true, requestsSent: 3, responsesReceived: 3 }],
    ];
    const tooFew = await built.subject.lossPercent();
    // 41 sent, one possibly still in flight, 36 answered: 4 lost of 41.
    peer.stats = [
      ['p0', { type: 'candidate-pair', state: 'succeeded', requestsSent: 50, responsesReceived: 50 }],
      ['p1', { type: 'candidate-pair', state: 'succeeded', nominated: true, requestsSent: 41, responsesReceived: 36 }],
    ];
    const nominated = await built.subject.lossPercent();
    peer.stats = [
      ['p', { type: 'candidate-pair', state: 'succeeded', nominated: true, requestsSent: 20, responsesReceived: 20 }],
    ];
    const clean = await built.subject.lossPercent();
    peer.stats = [['p', { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.02 }]];
    const noCounters = await built.subject.lossPercent();

    // Assert
    should([none, tooFew, nominated, clean, noCounters]).deepEqual([undefined, undefined, 10, 0, undefined]);
  });

  it('should close its connection when asked, and do nothing when it holds none', async () => {
    // Arrange
    const built = harness();
    built.subject.close();
    await connected(built);

    // Act
    built.subject.close();

    // Assert
    should(built.peers[0]?.closed).be.true();
  });
});

describe('the WebRTC signaller', () => {
  const respond = (status: number, body: unknown) =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

  it('should post the offer through the introducer and read the daemon’s answer', async () => {
    // Arrange
    const sent: Array<{ path: string; init?: RequestInit }> = [];
    const subject = webrtcSignaller(async (path, init) => {
      sent.push({ path, ...(init === undefined ? {} : { init }) });
      return respond(200, { sdp: 'answer sdp' });
    });

    // Act
    const actual = await subject('offer sdp', new AbortController().signal);

    // Assert
    should(actual).deepEqual({ kind: 'answered', sdp: 'answer sdp' });
    should(sent[0]?.path).equal('/v1/webrtc/offer');
    should(sent[0]?.init).match({ method: 'POST', cache: 'no-store', body: JSON.stringify({ sdp: 'offer sdp' }) });
  });

  it.each<[string, number, unknown, string]>([
    ['a route refusal', 404, { error: 'unknown route' }, 'unknown route'],
    [
      'a switched-off carrier',
      503,
      { error: 'peer-to-peer connections are switched off', code: 'webrtc_disabled' },
      'peer-to-peer connections are switched off',
    ],
    ['a refusal with no sentence', 429, { code: 'webrtc_busy' }, 'the machine refused WebRTC (429)'],
    ['a refusal with a blank sentence', 400, { error: '  ' }, 'the machine refused WebRTC (400)'],
    ['a body that is not JSON', 502, 'bad gateway', 'the machine refused WebRTC (502)'],
    [
      'an answer that is not one',
      200,
      { answer: 'x' },
      'the machine answered the WebRTC offer with something that is not an answer',
    ],
  ])('should turn %s into the sentence a person is shown', async (_name, status, body, expected) => {
    // Arrange
    const subject = webrtcSignaller(async () => respond(status, body));

    // Act
    const actual = await subject('offer', new AbortController().signal);

    // Assert
    should(actual).deepEqual({ kind: 'refused', reason: expected });
  });
});

describe('the WebRTC dialer', () => {
  function dialer() {
    const timers = new ManualTimers();
    const peers: FakePeer[] = [];
    const subject = new WebRtcDialer({
      createPeer: configuration => {
        const peer = new FakePeer(configuration.iceServers);
        peers.push(peer);
        return peer;
      },
      iceServers: [],
      timers,
    });
    const requests: string[] = [];
    const attempt = (daemonId: string, signal = new AbortController().signal) => ({
      daemon: { daemonId },
      signal,
      request: async (path: string) => {
        requests.push(`${daemonId} ${path}`);
        return new Response(JSON.stringify({ sdp: `answer for ${daemonId}` }), { status: 200 });
      },
    });
    /** Negotiate the newest peer to connected. */
    const connectNewest = async () => {
      await settle();
      peers.at(-1)?.gatherComplete();
      await settle();
      peers.at(-1)?.connect();
    };
    return { subject, peers, requests, attempt, connectNewest };
  }

  guarantee(
    ['R687'],
    'should keep one connection per daemon, signalling through that attempt’s introducer',
    async () => {
      // Arrange
      const { subject, peers, requests, attempt, connectNewest } = dialer();

      // Act
      const a = subject.dial(attempt('daemon-a'));
      await connectNewest();
      await a;
      const again = subject.dial(attempt('daemon-a'));
      peers[0]?.channels[1]?.open();
      await again;
      const b = subject.dial(attempt('daemon-b'));
      await connectNewest();
      await b;

      // Assert
      should(peers).have.length(2);
      should(requests).deepEqual(['daemon-a /v1/webrtc/offer', 'daemon-b /v1/webrtc/offer']);
      should(peers[0]?.remote).deepEqual(['answer for daemon-a']);
    },
  );

  it('should end only the attempt the router abandons: the other sessions keep their connection', async () => {
    // Arrange — a chat is left while its channel is still opening.
    const { subject, peers, requests, attempt, connectNewest } = dialer();
    const dialled = subject.dial(attempt('daemon-a'));
    await connectNewest();
    await dialled;
    const abort = new AbortController();
    const left = subject.dial(attempt('daemon-a', abort.signal));

    // Act
    abort.abort();
    await should(left).be.rejectedWith('the WebRTC attempt was cancelled');
    const next = subject.dial(attempt('daemon-a'));
    peers[0]?.channels[2]?.open();
    await next;

    // Assert
    should(peers.map(peer => peer.closed)).deepEqual([false]);
    should(peers[0]?.channels.map(channel => channel.closed)).deepEqual([false, true, false]);
    should(requests).have.length(1);
  });

  it('should say that the page’s own traffic was in the way of an answer, and only while it was', async () => {
    // Arrange
    const built = harness();
    const { subject, timers } = built;
    const nothingYet = subject.busy(3_000);
    const socket = await connected(built);
    timers.advance(60_000);
    const channel = built.peers[0]?.channels[0] as FakeChannel;
    const answered = (after: number): boolean => {
      socket.sendText('fy-ping');
      timers.advance(after);
      channel.onmessage?.({ data: 'fy-pong' });
      return subject.busy(after);
    };

    // Act
    const quiet = answered(3_000);
    timers.advance(60_000);
    channel.bufferedAmount = OWN_TRAFFIC_BYTES;
    socket.sendText('fy-ping');
    channel.bufferedAmount = 0;
    timers.advance(3_000);
    const uploading = subject.busy(3_000);
    timers.advance(60_000);
    for (let part = 0; part < 4; part += 1) {
      channel.onmessage?.({ data: new ArrayBuffer(OWN_TRAFFIC_BYTES / 4) });
      timers.advance(1_500);
    }
    const downloading = subject.busy(3_000);
    timers.advance(60_000);
    const over = answered(3_000);
    // What waited on a session that ended is in nobody's way.
    channel.bufferedAmount = OWN_TRAFFIC_BYTES;
    socket.close();
    const ended = subject.busy(3_000);

    // Assert
    should({ nothingYet, quiet, uploading, downloading, over, ended }).deepEqual({
      nothingYet: false,
      quiet: false,
      uploading: true,
      downloading: true,
      over: false,
      ended: false,
    });
  });

  it('should say a connection stands only while it is up, and only for the daemon it reaches', async () => {
    // Arrange
    const { subject, peers, attempt, connectNewest } = dialer();
    const before = subject.standing('daemon-a');
    const dialled = subject.dial(attempt('daemon-a'));
    await settle();
    const negotiating = subject.standing('daemon-a');

    // Act
    await connectNewest();
    await dialled;

    // Assert
    should([before, negotiating, subject.standing('daemon-a'), subject.standing('daemon-b')]).deepEqual([
      false,
      false,
      true,
      false,
    ]);
    const channel = peers[0]?.channels[0] as FakeChannel;
    channel.bufferedAmount = OWN_TRAFFIC_BYTES;
    should([subject.busy('daemon-a', 3_000), subject.busy('daemon-b', 3_000)]).deepEqual([true, false]);
    subject.release('daemon-a');
    should(peers[0]?.closed).be.true();
    should(subject.standing('daemon-a')).be.false();
  });

  it('should release one daemon’s connection and no other, and release nothing it never held', async () => {
    // Arrange
    const { subject, peers, attempt, connectNewest } = dialer();
    const a = subject.dial(attempt('daemon-a'));
    await connectNewest();
    await a;
    const b = subject.dial(attempt('daemon-b'));
    await connectNewest();
    await b;

    // Act
    subject.release('daemon-a');
    subject.release('never-dialled');

    // Assert
    should(peers.map(peer => peer.closed)).deepEqual([true, false]);
  });

  it('should not listen for an abort that already happened', async () => {
    // Arrange
    const { subject, attempt } = dialer();
    const abort = new AbortController();
    abort.abort();

    // Act + Assert
    await should(subject.dial(attempt('daemon-a', abort.signal))).be.rejectedWith('the WebRTC attempt was cancelled');
  });

  guarantee(
    ['R670', 'R685'],
    'should drop every connection when the network changes, and report no round trip after',
    async () => {
      // Arrange
      const { subject, peers, attempt, connectNewest } = dialer();
      const dialled = subject.dial(attempt('daemon-a'));
      await connectNewest();
      await dialled;
      peers[0]?.stats.push([
        'p',
        { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.03 },
      ]);
      const before = await subject.rttMs('daemon-a');

      // Act
      subject.networkChanged();

      // Assert
      should(before).equal(30);
      should(peers[0]?.closed).be.true();
      should(await subject.rttMs('daemon-a')).be.undefined();
      should(await subject.rttMs('never-dialled')).be.undefined();
    },
  );

  it('should report the dialled daemon’s path loss, and none for a daemon it never dialled', async () => {
    // Arrange
    const { subject, peers, attempt, connectNewest } = dialer();
    const dialled = subject.dial(attempt('daemon-a'));
    await connectNewest();
    await dialled;
    peers[0]?.stats.push([
      'p',
      { type: 'candidate-pair', state: 'succeeded', nominated: true, requestsSent: 41, responsesReceived: 36 },
    ]);

    // Act
    const loss = await subject.lossPercent('daemon-a');
    const unknown = await subject.lossPercent('never-dialled');

    // Assert
    should([loss, unknown]).deepEqual([10, undefined]);
  });
});

describe('the browser’s own WebRTC dialer', () => {
  guarantee(
    ['R678'],
    'should ask one STUN server with no credential and never tell it which daemon or session the peer is for',
    async () => {
      // Arrange — two daemons with fingerprints, dialled through the real default dialer over a recording constructor.
      const configurations: unknown[] = [];
      const subject = browserWebRtcDialer({
        RTCPeerConnection: class {
          constructor(configuration: { readonly iceServers: readonly { readonly urls: string }[] }) {
            configurations.push(configuration);
            // biome-ignore lint/correctness/noConstructorReturn: the stand-in IS the scripted peer.
            return new FakePeer(configuration.iceServers);
          }
        },
      });
      const daemons = [`fy_daemon_${'A'.repeat(43)}`, `fy_daemon_${'B'.repeat(43)}`];

      // Act
      for (const daemonId of daemons) {
        void subject
          ?.dial({
            daemon: { daemonId },
            signal: new AbortController().signal,
            request: async () => new Response(JSON.stringify({ sdp: 'answer' })),
          })
          .catch(() => undefined);
        await settle();
      }

      // Assert — the same one STUN url and nothing else for both, and neither fingerprint reaches the configuration.
      should(configurations).have.length(2);
      should(configurations[0]).deepEqual(configurations[1]);
      should(configurations[0]).deepEqual({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
      for (const daemonId of daemons) should(JSON.stringify(configurations)).not.containEql(daemonId);
      should(JSON.stringify(configurations)).not.match(/turn:|username|credential/u);
      should(DEFAULT_WEBRTC_ICE_SERVERS).have.length(1);
      should(DEFAULT_WEBRTC_ICE_SERVERS.every(url => url.startsWith('stun:'))).be.true();
    },
  );

  it('should be absent where the browser has no RTCPeerConnection', () => {
    // Act + Assert
    should(browserWebRtcDialer({})).be.undefined();
  });

  it('should dial with the browser’s RTCPeerConnection, asking the default STUN server', async () => {
    // Arrange
    const made: FakePeer[] = [];
    const subject = browserWebRtcDialer({
      RTCPeerConnection: class {
        constructor(configuration: { readonly iceServers: readonly { readonly urls: string }[] }) {
          const peer = new FakePeer(configuration.iceServers);
          made.push(peer);
          // biome-ignore lint/correctness/noConstructorReturn: the stand-in IS the scripted peer.
          return peer;
        }
      },
    });

    // Act
    const dial = subject?.dial({
      daemon: { daemonId: 'daemon-a' },
      signal: new AbortController().signal,
      request: async () => new Response(JSON.stringify({ sdp: 'answer' })),
    });
    await settle();
    made[0]?.gatherComplete();
    await settle();
    made[0]?.connect();
    const socket = await dial;
    const opened = new Promise<void>(resolve => {
      if (socket !== undefined) socket.onOpen = resolve;
    });

    // Assert — announced on the real clock, after the dial resolved.
    await opened;
    should(made[0]?.iceServers).deepEqual([{ urls: 'stun:stun.cloudflare.com:3478' }]);
    subject?.release('daemon-a');
    should(made[0]?.closed).be.true();
  });
});

import { scriptedModule, type ScriptedPeer } from '../../support/scripted-webrtc-engine.ts';
import { clock } from '../../support/io.ts';
/**
 * The WebRTC engine's self-test, against the REAL libdatachannel wherever the property is the engine.
 *
 * The ready case runs the actual native addon this daemon ships: two peers on loopback, a data
 * channel, an echo. That is the claim `fyd --check` makes on every machine, so it is proved with the
 * library rather than a picture of it. The failure cases substitute the module, because the point of
 * each is what the adapter SAYS when the library is missing, broken, or silent — states a working
 * install cannot be put into on demand.
 */

import { describe, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import should from 'should';
import {
  NodeDataChannelEngine,
  loadNodeDataChannel,
  type EngineDataChannel,
  type EnginePeerConnection,
  type NodeDataChannelModule,
} from '../../../daemon/adapters/webrtc/node-datachannel-engine.ts';
import {
  WEBRTC_SELF_TEST_CHANNEL,
  WebRtcEngineUnavailable,
  WebRtcOfferRefused,
} from '../../../daemon/lib/webrtc/index.ts';
import { waitFor } from '../support/wait-for.ts';
import { PeerWatch, withFreshOfferor } from '../support/webrtc-peer.ts';

/** A data channel that records what it was sent and lets a case decide what comes back. */
class FakeChannel implements EngineDataChannel {
  opened: (() => void) | undefined;
  getLabel(): string {
    return WEBRTC_SELF_TEST_CHANNEL;
  }
  onClosed(): void {}
  sendMessageBinary(): boolean {
    return true;
  }
  bufferedAmount(): number {
    return 0;
  }
  received: ((message: string | ArrayBuffer | Buffer) => void) | undefined;
  readonly sent: string[] = [];

  onOpen(callback: () => void): void {
    this.opened = callback;
  }

  onMessage(callback: (message: string | ArrayBuffer | Buffer) => void): void {
    this.received = callback;
  }

  sendMessage(message: string): boolean {
    this.sent.push(message);
    return true;
  }

  close(): void {}
}

/** A module whose offering peer opens one channel and hands it to `script`; nothing else happens. */
function fakeModule(
  script: (channel: FakeChannel) => void,
  options: { readonly closeThrows?: boolean } = {},
): { readonly module: NodeDataChannelModule; readonly closed: string[] } {
  const closed: string[] = [];
  class FakePeer implements EnginePeerConnection {
    constructor(private readonly name: string) {}
    onLocalDescription(): void {}
    onLocalCandidate(): void {}
    onGatheringStateChange(): void {}
    onStateChange(): void {}
    localDescription(): null {
      return null;
    }
    onDataChannel(): void {}
    setRemoteDescription(): void {}
    addRemoteCandidate(): void {}
    createDataChannel(): EngineDataChannel {
      const channel = new FakeChannel();
      queueMicrotask(() => script(channel));
      return channel;
    }
    close(): void {
      closed.push(this.name);
      if (options.closeThrows === true) throw new Error('already closed');
    }
  }
  return { module: { PeerConnection: FakePeer, getLibraryVersion: () => '9.9.9', cleanup: () => undefined }, closed };
}

describe('the node-datachannel WebRTC engine', () => {
  it('should prove the real native engine by echoing between two loopback peers', async () => {
    // Arrange
    const subject = new NodeDataChannelEngine({ clock });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual.kind).equal('ready');
    if (actual.kind !== 'ready') return;
    should(actual.library).match(/^libdatachannel \d+\.\d+\.\d+/u);
    should(actual.selfTestMs).be.aboveOrEqual(0);
  });

  it('should time the self-test on the injected clock, from the peers to the echo', async () => {
    // Arrange
    const ticks = [100, 142];
    const { module, closed } = fakeModule(channel => {
      channel.opened?.();
      channel.received?.(channel.sent[0] ?? '');
    });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, now: () => ticks.shift() ?? 0 });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({ kind: 'ready', library: 'libdatachannel 9.9.9', selfTestMs: 42 });
    should(closed).deepEqual(['fy-self-test-offer', 'fy-self-test-answer']);
  });

  it('should report an engine that cannot be loaded as unavailable, naming the platform and the first line', async () => {
    // Arrange
    const subject = new NodeDataChannelEngine({
      clock,
      load: async () => {
        throw new Error('Cannot load native addon\n    at loadBinding (node-datachannel.mjs:64)');
      },
    });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({
      kind: 'unavailable',
      reason: `the WebRTC engine could not be loaded on ${process.platform}-${process.arch} (Cannot load native addon)`,
    });
  });

  it('should report a load failure that threw something other than an Error', async () => {
    // Arrange
    const subject = new NodeDataChannelEngine({ clock, load: () => Promise.reject('dlopen failed') });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({
      kind: 'unavailable',
      reason: `the WebRTC engine could not be loaded on ${process.platform}-${process.arch} (dlopen failed)`,
    });
  });

  it('should report peers that never connect within the deadline, and still close them', async () => {
    // Arrange
    const { module, closed } = fakeModule(() => undefined);
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, timeoutMs: 20 });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({
      kind: 'unavailable',
      reason: 'two local WebRTC peers did not connect and echo within 20 ms',
    });
    should(closed).deepEqual(['fy-self-test-offer', 'fy-self-test-answer']);
  });

  it('should report an echo that came back different, and ignore anything after the verdict', async () => {
    // Arrange
    const { module } = fakeModule(channel => {
      channel.received?.('not the probe');
      channel.received?.(WEBRTC_SELF_TEST_CHANNEL);
    });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({ kind: 'unavailable', reason: 'the WebRTC self-test echoed the wrong message' });
  });

  it('should report a peer the engine refused to create, and survive a peer that will not close', async () => {
    // Arrange
    const { module: base } = fakeModule(() => undefined, { closeThrows: true });
    let created = 0;
    const module: NodeDataChannelModule = {
      getLibraryVersion: base.getLibraryVersion,
      cleanup: base.cleanup,
      PeerConnection: class extends base.PeerConnection {
        constructor(name: string, config: { readonly iceServers: string[]; readonly bindAddress?: string }) {
          super(name, config);
          created += 1;
          if (created === 2) throw new Error('no free port');
        }
      },
    };
    const subject = new NodeDataChannelEngine({ clock, load: async () => module });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({
      kind: 'unavailable',
      reason: 'the WebRTC engine loaded but could not open a peer (no free port)',
    });
  });
});

describe('the node-datachannel engine answering an offer', () => {
  it('should refuse an offer the real engine cannot parse, as a refusal rather than a fault', async () => {
    // Arrange
    const subject = new NodeDataChannelEngine({ clock });

    // Act + Assert
    await should(subject.answer('this is not an SDP', [])).be.rejectedWith(WebRtcOfferRefused);
  });

  it('should answer as soon as gathering completes, and only with an answer', async () => {
    // Arrange
    const { module } = scriptedModule({ onRemote: peer => queueMicrotask(() => peer.gathering?.('complete')) });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, gatherCapMs: 60_000 });

    // Act
    const actual = await subject.answer('offer', ['stun:stun.example.test']);

    // Assert
    should(actual.sdp).equal('scripted answer');
  });

  it('should answer a short grace after the first public address, without waiting for complete', async () => {
    // Arrange — a host candidate starts nothing; the first srflx starts the grace, a second one does not restart it.
    const { module } = scriptedModule({
      onRemote: peer =>
        queueMicrotask(() => {
          peer.gathering?.('in-progress');
          peer.candidate?.('a=candidate:1 1 UDP 1 192.0.2.1 5000 typ host', '0');
          peer.candidate?.('a=candidate:2 1 UDP 1 198.51.100.7 6000 typ srflx raddr 0.0.0.0 rport 0', '0');
          peer.candidate?.('a=candidate:3 1 UDP 1 198.51.100.8 6001 typ srflx', '0');
        }),
    });
    const subject = new NodeDataChannelEngine({
      clock,
      load: async () => module,
      gatherCapMs: 60_000,
      reflexiveGraceMs: 5,
    });

    // Act
    const actual = await subject.answer('offer', []);

    // Assert
    should(actual.sdp).equal('scripted answer');
  });

  it('should answer with what it has at the cap when gathering never settles', async () => {
    // Arrange
    const { module } = scriptedModule({});
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, gatherCapMs: 10 });

    // Act
    const actual = await subject.answer('offer', []);

    // Assert
    should(actual.sdp).equal('scripted answer');
  });

  it.each([
    ['no description at all', null],
    ['a description that is not an answer', { sdp: 'x', type: 'offer' }],
  ])('should refuse an offer that left the engine with %s, and close the peer', async (_name, description) => {
    // Arrange
    const { module, peers } = scriptedModule({ description, onRemote: peer => peer.gathering?.('complete') });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module });

    // Act + Assert
    await should(subject.answer('offer', [])).be.rejectedWith('the engine produced no answer for that offer');
    should(peers[0]?.closed).equal(1);
  });

  it('should refuse an offer the engine threw on, naming its first line, and close the peer', async () => {
    // Arrange
    const { module, peers } = scriptedModule({ refuseRemote: true });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module });

    // Act + Assert
    await should(subject.answer('offer', [])).be.rejectedWith('Invalid SDP');
    should(peers[0]?.closed).equal(1);
  });

  it('should refuse an offer as unavailable while the library will not load, and load it once it does', async () => {
    // Arrange
    const { module } = scriptedModule({ onRemote: peer => peer.gathering?.('complete') });
    let loads = 0;
    const subject = new NodeDataChannelEngine({
      clock,
      load: async () => {
        loads += 1;
        if (loads === 1) throw new Error('first load fails');
        return module;
      },
    });

    // Act
    const refused: unknown = await subject.answer('offer', []).catch((error: unknown) => error);
    await subject.answer('offer', []);
    await subject.answer('offer', []);

    // Assert
    should(refused).be.instanceOf(WebRtcEngineUnavailable);
    should((refused as Error).message).equal(
      `the WebRTC engine could not be loaded on ${process.platform}-${process.arch} (first load fails)`,
    );
    should(loads).equal(2);
  });

  it('should hand the carrier guarded channels and a peer that ends once, on failure or close only', async () => {
    // Arrange
    const { module, peers } = scriptedModule({ onRemote: peer => peer.gathering?.('complete') });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module });
    const { peer } = await subject.answer('offer', []);
    const native = peers[0] as ScriptedPeer;
    const ends: string[] = [];
    peer.onClosed(() => ends.push('ended'));
    const received: Array<string | Uint8Array> = [];
    let closedChannel = 0;
    const listeners: { message?: (message: string | ArrayBuffer | Buffer) => void; closed?: () => void } = {};
    const broken: EngineDataChannel = {
      getLabel: () => 'fy-session',
      onOpen: () => undefined,
      onMessage: callback => {
        listeners.message = callback;
      },
      onClosed: callback => {
        listeners.closed = callback;
      },
      sendMessage: () => {
        throw new Error('channel is closed');
      },
      sendMessageBinary: () => {
        throw new Error('channel is closed');
      },
      bufferedAmount: () => {
        throw new Error('channel is closed');
      },
      close: () => {
        throw new Error('channel is closed');
      },
    };
    const working: EngineDataChannel = {
      ...broken,
      sendMessage: () => true,
      sendMessageBinary: () => true,
      bufferedAmount: () => 2048,
      close: () => undefined,
    };
    const ports: Parameters<Parameters<typeof peer.onChannel>[0]>[0][] = [];
    peer.onChannel(port => {
      ports.push(port);
      port.onMessage(frame => received.push(frame));
      port.onClosed(() => (closedChannel += 1));
    });

    // Act
    native.channelListener?.(broken);
    native.channelListener?.(working);
    const [brokenPort, workingPort] = ports;
    const outcomes = [
      brokenPort?.send(new Uint8Array(2)),
      brokenPort?.sendText('fy-ping'),
      brokenPort?.bufferedBytes(),
      workingPort?.send(new Uint8Array(2)),
      workingPort?.sendText('fy-ping'),
      workingPort?.bufferedBytes(),
    ];
    brokenPort?.close();
    listeners.message?.('fy-pong');
    listeners.message?.(new Uint8Array([1, 2]).buffer);
    listeners.message?.(Buffer.from([3, 4, 5]));
    listeners.closed?.();
    listeners.closed?.();
    native.stateListener?.('connecting');
    native.stateListener?.('disconnected');
    native.stateListener?.('failed');
    native.stateListener?.('closed');
    peer.close();

    // Assert
    should(brokenPort?.label).equal('fy-session');
    should(outcomes).deepEqual([false, false, 0, true, true, 2048]);
    should(received).deepEqual(['fy-pong', new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])]);
    should(closedChannel).equal(1);
    should(ends).deepEqual(['ended']);
    should(native.closed).equal(1);
  });
});

/** The library's own threads in this process — one worker per core, its poller and the SCTP pair — by name. */
function libraryThreads(): number {
  return readdirSync('/proc/self/task').filter(task => {
    // A thread listed by readdir can end before its `comm` is read; an ended thread is not running, so it
    // is not counted. Reading it unguarded threw ENOENT exactly while the library was shutting threads down.
    let name: string;
    try {
      name = readFileSync(`/proc/self/task/${task}/comm`, 'utf8').trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    return name.startsWith('RTC') || name.startsWith('SCTP');
  }).length;
}

/** A browser stand-in: a real peer on loopback with one channel, offering non-trickle. */
async function loopbackOffer(): Promise<{
  readonly sdp: string;
  readonly accept: (answer: string) => Promise<void>;
  readonly close: () => void;
}> {
  const module = await loadNodeDataChannel();
  const peer = new module.PeerConnection('engine-test-browser', { iceServers: [], bindAddress: '127.0.0.1' });
  const watch = new PeerWatch('engine-test-browser', peer);
  const channel = peer.createDataChannel('fy-session');
  await watch.gathered();
  const offer = peer.localDescription();
  if (offer === null) throw new Error('the browser peer produced no offer');
  // Offer WITHOUT candidates: with them the daemon-side answerer starts its connectivity checks the moment it answers, and
  // on a loaded runner they reach this stand-in before it has applied the answer, so it goes connecting -> failed -> closed
  // by itself (int-after run 51204770498, rare). The answer carries the daemon's own candidates; the
  // stand-in's address is learned from the checks, as a browser's would be. (The answer then needs a non-loopback address
  // of the host: on a machine with only `lo` these two tests are expected to fail.)
  const sdp = offer.sdp
    .split('\r\n')
    .filter(line => !line.startsWith('a=candidate') && !line.startsWith('a=end-of-candidates'))
    .join('\r\n');
  return {
    sdp,
    accept: async answer => {
      watch.answered(answer);
      await watch.opened(channel, 'fy-session');
    },
    close: () => peer.close(),
  };
}

/** A browser stand-in answered by `subject` and connected to it, tried afresh if the stand-in closed early. */
async function answerLoopback(subject: NodeDataChannelEngine): Promise<{
  readonly browser: Awaited<ReturnType<typeof loopbackOffer>>;
  readonly answered: Awaited<ReturnType<NodeDataChannelEngine['answer']>>;
}> {
  return withFreshOfferor(async () => {
    const browser = await loopbackOffer();
    const answered = await subject.answer(browser.sdp, []);
    try {
      await browser.accept(answered.sdp);
    } catch (error) {
      answered.peer.close();
      browser.close();
      throw error;
    }
    return { browser, answered };
  });
}

async function until(what: string, condition: () => boolean): Promise<void> {
  await waitFor(condition, what);
}

describe('the node-datachannel engine’s lifetime', () => {
  it('should hand the library back only once no peer it made is open, and start it again for the next answer', async () => {
    // Arrange
    const real = await loadNodeDataChannel();
    const cleanups: string[] = [];
    const subject = new NodeDataChannelEngine({
      clock,
      load: async () => ({
        PeerConnection: real.PeerConnection,
        getLibraryVersion: real.getLibraryVersion,
        cleanup: () => {
          cleanups.push('cleanup');
          real.cleanup();
        },
      }),
    });

    // Act
    const { browser, answered } = await answerLoopback(subject);
    subject.release();
    const whileOpen = [...cleanups];
    answered.peer.close();
    answered.peer.close();
    browser.close();
    subject.release();
    const { browser: again, answered: reanswered } = await answerLoopback(subject);
    reanswered.peer.close();
    again.close();
    subject.release();

    // Assert
    should(whileOpen).be.empty();
    should(cleanups).deepEqual(['cleanup', 'cleanup']);
  });

  it.if(process.platform === 'linux')(
    'should stop every library thread on release and run none until the next answer',
    async () => {
      // Arrange
      const subject = new NodeDataChannelEngine({ clock });
      const { browser, answered } = await answerLoopback(subject);
      const started = libraryThreads();
      answered.peer.close();
      browser.close();

      // Act
      subject.release();
      await until('the library threads to stop', () => libraryThreads() === 0);
      const released = libraryThreads();

      // Assert
      should(started).be.above(2);
      should(released).equal(0);
    },
  );

  it('should count the self-test’s peers, and hand the library back once they closed', async () => {
    // Arrange
    const { module } = fakeModule(channel => {
      channel.opened?.();
      channel.received?.(channel.sent[0] ?? '');
    });
    let cleaned = 0;
    const subject = new NodeDataChannelEngine({
      clock,
      load: async () => ({
        ...module,
        cleanup: () => {
          cleaned += 1;
        },
      }),
    });

    // Act
    await subject.selfTest();
    subject.release();

    // Assert
    should(cleaned).equal(1);
  });

  it('should release nothing before the library was ever loaded', () => {
    // Arrange
    let loads = 0;
    const subject = new NodeDataChannelEngine({
      clock,
      load: async () => {
        loads += 1;
        throw new Error('never asked');
      },
    });

    // Act
    subject.release();

    // Assert
    should(loads).equal(0);
  });

  it('should mark the engine broken when the library cannot stop, and refuse every later offer saying so', async () => {
    // Arrange
    const { module } = fakeModule(channel => {
      channel.opened?.();
      channel.received?.(channel.sent[0] ?? '');
    });
    let cleaned = 0;
    const subject = new NodeDataChannelEngine({
      clock,
      load: async () => ({
        ...module,
        cleanup: () => {
          cleaned += 1;
          throw new Error('libdatachannel error# cleanup timeout (possible deadlock)\n  at native');
        },
      }),
    });
    await subject.selfTest();

    // Act
    subject.release();
    subject.release();
    const refused: unknown = await subject.answer('offer', []).catch((error: unknown) => error);

    // Assert
    should(cleaned).equal(1);
    should(refused).be.instanceOf(WebRtcEngineUnavailable);
    should((refused as Error).message).equal(
      'the WebRTC engine did not stop cleanly (libdatachannel error# cleanup timeout (possible deadlock)); ' +
        'restart the daemon to use peer-to-peer connections again',
    );
  });
});

/**
 * Two peers wired the way the native library behaves: its callbacks arrive from its own threads, a
 * candidate can land before the other peer has its remote description, and a peer that was closed
 * throws from `addRemoteCandidate` — a throw that, out of a native callback, aborts the process.
 */
function racingModule(
  options: {
    readonly candidateEarly?: boolean;
    readonly addAlwaysThrows?: boolean;
    readonly remoteDescriptionThrows?: boolean;
    readonly incomingChannelThrows?: boolean;
  } = {},
) {
  const closed: string[] = [];
  const peers: RacingPeer[] = [];
  class RacingPeer implements EnginePeerConnection {
    descriptionListener: ((sdp: string, type: string) => void) | undefined;
    candidateListener: ((candidate: string, mid: string) => void) | undefined;
    dataChannelListener: ((channel: EngineDataChannel) => void) | undefined;
    remoteSet = false;
    shut = false;
    readonly channel = new FakeChannel();
    constructor(readonly name: string) {
      peers.push(this);
    }
    onLocalDescription(callback: (sdp: string, type: string) => void): void {
      this.descriptionListener = callback;
    }
    onLocalCandidate(callback: (candidate: string, mid: string) => void): void {
      this.candidateListener = callback;
    }
    onGatheringStateChange(): void {}
    onStateChange(): void {}
    onDataChannel(callback: (channel: EngineDataChannel) => void): void {
      this.dataChannelListener = callback;
    }
    localDescription(): null {
      return null;
    }
    setRemoteDescription(): void {
      if (options.remoteDescriptionThrows === true) throw new Error('bad description');
      if (this.shut) throw new Error('peer is closed');
      this.remoteSet = true;
      if (this.name === 'fy-self-test-answer') {
        if (options.incomingChannelThrows === true) {
          const incoming = new FakeChannel();
          incoming.onMessage = () => {
            throw new Error('channel is closed');
          };
          this.dataChannelListener?.(incoming);
        }
        if (options.candidateEarly !== false) this.candidateListener?.('candidate:answer', '0');
        this.descriptionListener?.('answer', 'answer');
        if (options.candidateEarly === false) this.candidateListener?.('candidate:answer', '0');
        return;
      }
      queueMicrotask(() => this.channel.opened?.());
    }
    addRemoteCandidate(): void {
      if (options.addAlwaysThrows === true) throw new Error('Got a remote candidate without ICE transport');
      if (!this.remoteSet || this.shut) {
        throw new Error('Got a remote candidate without ICE transport');
      }
    }
    createDataChannel(): EngineDataChannel {
      queueMicrotask(() => {
        if (options.candidateEarly !== false) this.candidateListener?.('candidate:offer', '0');
        this.descriptionListener?.('offer', 'offer');
        if (options.candidateEarly === false) this.candidateListener?.('candidate:offer', '0');
      });
      const channel = this.channel;
      channel.onOpen = callback => {
        channel.opened = callback;
      };
      channel.sendMessage = message => {
        channel.received?.(message);
        return true;
      };
      return channel;
    }
    close(): void {
      this.shut = true;
      closed.push(this.name);
    }
  }
  const module: NodeDataChannelModule = {
    PeerConnection: RacingPeer,
    getLibraryVersion: () => '9.9.9',
    cleanup: () => undefined,
  };
  return { module, peers, closed };
}

describe('the self-test against a native library that throws from its own callbacks', () => {
  it('should hold a candidate that arrives before its peer has a remote description, and never throw', async () => {
    // Arrange
    const { module, closed } = racingModule();
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, timeoutMs: 1000 });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({
      kind: 'ready',
      library: 'libdatachannel 9.9.9',
      selfTestMs: actual.kind === 'ready' ? actual.selfTestMs : -1,
    });
    should(closed).deepEqual(['fy-self-test-offer', 'fy-self-test-answer']);
  });

  it('should ignore a candidate that arrives after the verdict closed the peers', async () => {
    // Arrange
    const { module, peers } = racingModule();
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, timeoutMs: 1000 });
    await subject.selfTest();

    // Act
    const late = (): void => {
      for (const peer of peers) peer.candidateListener?.('candidate:late', '0');
    };

    // Assert
    should(late).not.throw();
  });

  it('should settle with a stated failure, not abort, when adding a candidate throws', async () => {
    // Arrange
    const { module, closed } = racingModule({ addAlwaysThrows: true });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, timeoutMs: 1000 });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({
      kind: 'unavailable',
      reason:
        'the WebRTC engine could not exchange candidates between two local peers (Got a remote candidate without ICE transport)',
    });
    should(closed).deepEqual(['fy-self-test-offer', 'fy-self-test-answer']);
  });

  it('should settle with a stated failure when a peer refuses the other one’s description', async () => {
    // Arrange
    const { module } = racingModule({ remoteDescriptionThrows: true });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, timeoutMs: 1000 });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({
      kind: 'unavailable',
      reason: 'the WebRTC engine could not exchange descriptions between two local peers (bad description)',
    });
  });

  it('should still reach the echo when no candidate arrives early', async () => {
    // Arrange
    const { module } = racingModule({ candidateEarly: false });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, timeoutMs: 1000 });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual.kind).equal('ready');
  });
});

describe('the self-test when a channel throws from its own callbacks', () => {
  it('should settle with a stated failure when sending on the offering peer throws', async () => {
    // Arrange
    const { module } = racingModule();
    class Throwing extends module.PeerConnection {
      override createDataChannel(): EngineDataChannel {
        const channel = super.createDataChannel(WEBRTC_SELF_TEST_CHANNEL);
        channel.sendMessage = () => {
          throw new Error('channel is closed');
        };
        return channel;
      }
    }
    const subject = new NodeDataChannelEngine({
      clock,
      load: async () => ({ ...module, PeerConnection: Throwing }),
      timeoutMs: 1000,
    });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({
      kind: 'unavailable',
      reason: 'the WebRTC engine could not send on the offering peer (channel is closed)',
    });
  });
});

describe('the self-test when the answering peer’s channel arrives', () => {
  it('should settle with a stated failure, not abort, when registering on the incoming channel throws', async () => {
    // Arrange
    const { module, closed } = racingModule({ incomingChannelThrows: true });
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, timeoutMs: 1000 });

    // Act
    const actual = await subject.selfTest();

    // Assert
    should(actual).deepEqual({
      kind: 'unavailable',
      reason: 'the WebRTC engine could not receive the channel on the answering peer (channel is closed)',
    });
    should(closed).deepEqual(['fy-self-test-offer', 'fy-self-test-answer']);
  });

  it('should skip registering on a channel announced after the verdict closed the peers', async () => {
    // Arrange
    const { module, peers } = racingModule();
    const subject = new NodeDataChannelEngine({ clock, load: async () => module, timeoutMs: 1000 });
    await subject.selfTest();
    let registered = 0;
    const late = new FakeChannel();
    late.onMessage = () => {
      registered += 1;
      throw new Error('channel is closed');
    };

    // Act
    const announce = (): void => {
      for (const peer of peers) peer.dataChannelListener?.(late);
    };

    // Assert
    should(announce).not.throw();
    should(registered).equal(0);
  });
});

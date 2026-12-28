import { it } from 'bun:test';
import should from 'should';
import {
  NodeDataChannelEngine,
  type EngineDataChannel,
  type EnginePeerConnection,
  type NodeDataChannelModule,
} from '../../../daemon/adapters/webrtc/node-datachannel-engine.ts';
import { WEBRTC_SELF_TEST_CHANNEL } from '../../../daemon/lib/webrtc/index.ts';
import { clock } from '../../support/io.ts';

/**
 * Two peers that keep the one rule of libdatachannel the self-test broke (v0.24.5, `PeerConnection::setRemoteDescription`):
 * a peer that has been given a candidate starts checking at once and, within the same milliseconds, handshakes with its
 * counterpart — and the counterpart's handshake check reads the description it was SENT, which is stored only after
 * `setRemoteDescription` returns. A candidate handed to one peer while the other holds no remote description yet is
 * therefore a handshake that fails, and with it both peers close ("Got a remote candidate without ICE transport").
 */
function loopbackPair(): { readonly module: NodeDataChannelModule; readonly violations: string[] } {
  const violations: string[] = [];
  const peers: Peer[] = [];
  class Channel implements EngineDataChannel {
    other: Channel | undefined;
    #opened: (() => void) | undefined;
    #message: ((message: string | ArrayBuffer | Buffer) => void) | undefined;
    getLabel(): string {
      return WEBRTC_SELF_TEST_CHANNEL;
    }
    onOpen(callback: () => void): void {
      this.#opened = callback;
    }
    onMessage(callback: (message: string | ArrayBuffer | Buffer) => void): void {
      this.#message = callback;
    }
    onClosed(): void {}
    sendMessage(message: string): boolean {
      queueMicrotask(() => this.other?.deliver(message));
      return true;
    }
    deliver(message: string): void {
      this.#message?.(message);
    }
    sendMessageBinary(): boolean {
      return true;
    }
    bufferedAmount(): number {
      return 0;
    }
    close(): void {}
    open(): void {
      this.#opened?.();
    }
  }
  class Peer implements EnginePeerConnection {
    remoteSet = false;
    candidates = 0;
    #description: ((sdp: string, type: string) => void) | undefined;
    #candidate: ((candidate: string, mid: string) => void) | undefined;
    #channel = new Channel();
    #remoteChannel = new Channel();
    constructor(private readonly name: string) {
      peers.push(this);
    }
    onLocalDescription(callback: (sdp: string, type: string) => void): void {
      this.#description = callback;
    }
    onLocalCandidate(callback: (candidate: string, mid: string) => void): void {
      this.#candidate = callback;
    }
    onGatheringStateChange(): void {}
    onStateChange(): void {}
    onDataChannel(callback: (channel: EngineDataChannel) => void): void {
      this.#offered = callback;
    }
    #offered: ((channel: EngineDataChannel) => void) | undefined;
    localDescription(): null {
      return null;
    }
    // The library announces a description, then its candidate, each from its own thread.
    #announce(type: string): void {
      setTimeout(() => this.#description?.(`${this.name} ${type}`, type), 0);
      setTimeout(() => this.#candidate?.(`candidate of ${this.name}`, '0'), 1);
    }
    createDataChannel(): EngineDataChannel {
      this.#channel.other = this.#remoteChannel;
      this.#remoteChannel.other = this.#channel;
      this.#announce('offer');
      return this.#channel;
    }
    setRemoteDescription(_sdp: string, type: never): void {
      const other = peers.find(peer => peer !== this);
      if (other === undefined) throw new Error('no counterpart');
      if (String(type) === 'offer') {
        this.#offered?.(other.#remoteChannel);
        this.#announce('answer');
      }
      // Stored only on the way out, as the library does.
      this.remoteSet = true;
    }
    addRemoteCandidate(): void {
      const other = peers.find(peer => peer !== this);
      if (other?.remoteSet !== true)
        violations.push(`${this.name} was given a candidate before ${other?.name} held a remote description`);
      this.candidates += 1;
      const [first, second] = peers;
      if (first !== undefined && second !== undefined && first.remoteSet && second.remoteSet) {
        first.#channel.open();
        first.#remoteChannel.open();
      }
    }
    close(): void {}
  }
  const module: NodeDataChannelModule = {
    PeerConnection: Peer as unknown as NodeDataChannelModule['PeerConnection'],
    getLibraryVersion: () => '9.9.9',
    cleanup: () => undefined,
  };
  return { module, violations };
}

it('should hand a candidate to a self-test peer only once both peers hold a remote description', async () => {
  // Arrange
  const { module, violations } = loopbackPair();
  const subject = new NodeDataChannelEngine({ clock, load: async () => module, timeoutMs: 1_000 });

  // Act
  const actual = await subject.selfTest();

  // Assert
  should(violations).deepEqual([]);
  should(actual.kind).equal('ready');
});

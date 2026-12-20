/**
 * A host link end to end in one process: the real session layer on one side, the real client and link open on the other,
 * and a fake carrier between them that a test can hold, capture, replay and drop. Nothing about the protocol is loosened:
 * the handshake, the sealing and the credit window are the real ones over real WebCrypto.
 */
import type { CarrierKey, HolderId } from '../../../contract/ids.ts';
import type { CarrierLink, HolderWatch, LinkDispatch, ModeProof, SessionMode } from '../../../contract/session.ts';
import { isSessionEnd } from '../../../contract/session.ts';
import type { ByteLink } from '../../../bus/lib/framed.ts';
import { createLinkDispatch, type AcceptedLink, linkEnd } from '../../../host/link/lib/daemon-end.ts';
import type { LinkOpen } from '../../../contract/session.ts';
import type { HostKeySigner } from '../../../host/link/lib/open-link.ts';
import type { CarrierEnd, ClientCarrier } from '../../../host/session/client/lib/client.ts';
import { createSessionLayer, toBase64Url, type SessionLayerHost } from '../../../host/session/index.ts';
import { fixedClock, type DrivenClock } from '../../../testing/clock.ts';
import { newDaemonIdentity, relayCrypto } from '../host-session/identities.ts';

/** An Ed25519 host key: the signer a host holds, and the public half the daemon's mode answers with. */
export async function hostKey(
  linkId = 'host-a',
): Promise<HostKeySigner & { readonly spki: string; sign: HostKeySigner['sign'] }> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)));
  return {
    linkId,
    spki,
    sign: async message =>
      new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message as BufferSource)),
  };
}

/** The `link` session mode over an in-memory key table. */
class FakeLinkMode implements SessionMode {
  readonly principalKind = 'link' as const;
  readonly keys = new Map<string, string>();
  readonly watches: HolderWatch[] = [];
  releases = 0;
  /** What the mode says of an id it holds no key for; `undefined` is a mode that does not say. */
  wasRevoked?: (proof: ModeProof) => Promise<boolean>;
  /** `true`: `watch` answers nothing, as a mode whose key went away meanwhile does. */
  unwatchable = false;

  async holder(proof: ModeProof): Promise<{ holder: HolderId; key: string } | undefined> {
    const linkId = (proof.body as { linkId: string }).linkId;
    const key = this.keys.get(linkId);
    return key === undefined ? undefined : { holder: linkId as HolderId, key };
  }

  watch(_holder: HolderId, watch: HolderWatch): (() => void) | undefined {
    if (this.unwatchable) return undefined;
    this.watches.push(watch);
    return () => {
      this.releases += 1;
    };
  }
}

/** One fake connection between a client and the layer. */
export interface FakeConnection {
  readonly carrier: ClientCarrier;
  readonly link: CarrierLink;
  /** Every frame the client sent, in order. */
  readonly sent: Uint8Array[];
  /** Every frame the daemon sent, in order. */
  readonly received: Uint8Array[];
  /** While true, frames the client sends are held, not delivered. */
  hold: boolean;
  /** While true, the daemon's frames are not pulled (the peer is not reading). */
  pause: boolean;
  /** Hand the client a frame as if the daemon had sent it. */
  inject(bytes: Uint8Array): void;
  /** Deliver every frame held while `hold` was on, in order, and stop holding. */
  release(): void;
  /** Deliver one captured client frame again, as a captured record replayed by something on the path. */
  replay(bytes: Uint8Array): void;
  /** The path dies under both ends. */
  drop(): void;
  /** Pull what the daemon has ready. */
  pull(): void;
  /** What the carrier last ended with, seen by the client. */
  ended: CarrierEnd | undefined;
}

export interface LinkRig {
  readonly clock: DrivenClock;
  readonly layer: SessionLayerHost;
  readonly daemonId: string;
  readonly mode: FakeLinkMode;
  readonly accepted: AcceptedLink[];
  /** With `raw`, the daemon's byte link of each accepted session, before any bus sits on it. */
  readonly rawLinks: { readonly open: LinkOpen; readonly link: ByteLink }[];
  readonly state: { modeOn: boolean; links: boolean; admit: boolean; throwOnAccept: boolean };
  connect(): FakeConnection;
}

export async function makeLinkRig(
  options: {
    readonly raw?: boolean;
    readonly dispatch?: LinkDispatch;
    readonly onAccept?: (link: ByteLink) => void;
    /** Called as the link is attached, before anything can arrive on it: where a bus must be built. */
    readonly onAttach?: (link: AcceptedLink) => void;
    /** A `pair` mode: what redeems a code (the host's `tails link <code>`). */
    readonly pair?: SessionMode;
  } = {},
): Promise<LinkRig> {
  const identity = await newDaemonIdentity();
  const clock = fixedClock();
  const mode = new FakeLinkMode();
  const accepted: AcceptedLink[] = [];
  const rawLinks: { readonly open: LinkOpen; readonly link: ByteLink }[] = [];
  const state = { modeOn: true, links: true, admit: true, throwOnAccept: false };
  const dispatch = createLinkDispatch({
    admit: () => {
      if (state.throwOnAccept) throw new Error('the registry is down');
      return state.admit;
    },
    attach: link => {
      accepted.push(link);
      options.onAttach?.(link);
    },
  });
  // The rig's `links` switch is read live, so a test can take the link dispatch away after the layer is built.
  const linked = createSessionLayer({
    crypto: relayCrypto,
    identity,
    modes: key => (key === 'pair' ? options.pair : undefined),
    linkMode: () => (state.modeOn ? mode : undefined),
    dispatch: async () => {
      throw new Error('a host link dispatches no request');
    },
    sockets: { upgrade: async () => ({ outcome: 'unclaimed' }), reauthorize: () => true },
    links: {
      accept: async (open, downstream) => {
        if (!state.links) return undefined;
        if (options.raw !== true) return await (options.dispatch ?? dispatch).accept(open, downstream);
        const { link, endpoint } = linkEnd(downstream);
        rawLinks.push({ open, link });
        options.onAccept?.(link);
        return endpoint;
      },
    },
    clock,
  });
  return {
    clock,
    layer: linked,
    daemonId: identity.daemonId,
    mode,
    accepted,
    rawLinks,
    state,
    connect: () => connectFake(linked),
  };
}

function connectFake(layer: SessionLayerHost): FakeConnection {
  const link = layer.open('direct' as CarrierKey);
  const frames = new Set<(bytes: Uint8Array) => void>();
  const ends = new Set<(end: CarrierEnd) => void>();
  const sent: Uint8Array[] = [];
  const received: Uint8Array[] = [];
  const held: Uint8Array[] = [];
  let over = false;
  const connection: FakeConnection = {
    sent,
    received,
    hold: false,
    pause: false,
    ended: undefined,
    link,
    carrier: {
      send: bytes => {
        sent.push(bytes);
        if (connection.hold) held.push(bytes);
        else link.inbound(bytes);
      },
      onFrame: listener => {
        frames.add(listener);
        return () => frames.delete(listener);
      },
      onEnd: listener => {
        ends.add(listener);
        return () => ends.delete(listener);
      },
      close: (code, reason) => {
        link.closed(reason);
        finish({ code, reason });
      },
    },
    release: () => {
      connection.hold = false;
      for (const bytes of held.splice(0)) link.inbound(bytes);
    },
    replay: bytes => link.inbound(bytes),
    inject: bytes => {
      for (const listener of [...frames]) listener(bytes);
    },
    drop: () => {
      link.closed('the path died');
      finish({ code: 1006, reason: 'the path died' });
    },
    pull: () => pull(),
  };
  const finish = (end: CarrierEnd): void => {
    if (over) return;
    over = true;
    connection.ended = end;
    for (const listener of [...ends]) listener(end);
  };
  const pull = (): void => {
    if (over || connection.pause) return;
    for (;;) {
      const next = link.outbound.next();
      if (next === undefined) return;
      if (isSessionEnd(next)) {
        // After the frames before it, as a socket delivers: the daemon's last sealed word is heard, then the close.
        const end = { code: next.code, reason: next.reason };
        queueMicrotask(() => finish(end));
        return;
      }
      received.push(next.bytes);
      const bytes = next.bytes;
      queueMicrotask(() => {
        if (!over) for (const listener of [...frames]) listener(bytes);
      });
    }
  };
  link.outbound.onReady(() => pull());
  return connection;
}

/**
 * Wait, in real turns of the loop, for a condition: a bounded wait that names what never arrived. WebCrypto runs on the
 * thread pool, so every few turns the wait yields a real millisecond for it to answer; nothing here depends on how long that takes.
 */
export async function until(check: () => boolean, what: string, turns = 60_000): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    if (check()) return;
    await new Promise(resolve => (turn % 40 === 39 ? setTimeout(resolve, 1) : setImmediate(resolve)));
  }
  throw new Error(`never arrived: ${what}`);
}

/**
 * Let the thread pool finish what WebCrypto has in flight. There is nothing to observe when a daemon has verified a renewal
 * (it says nothing), so a test that must not move the clock past it waits one real beat; the assertion after it is on an outcome.
 */
export const cryptoBeat = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 30));

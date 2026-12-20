/**
 * A host link end to end in one process: the real session layer with Gate's `link` mode on one side, the real session client and
 * link open on the other, and an in-memory carrier between them. The handshake, the sealing and the credit window are the real
 * ones over real WebCrypto; only the socket is replaced.
 */
import type { CarrierKey, CarrierLink, LinkDispatch, SessionMode } from '@ferretry/kernel/contract';
import { isSessionEnd } from '@ferretry/kernel/contract';
import { link, session } from '@ferretry/kernel/host';
import { fixedClock, type DrivenClock } from '@ferretry/kernel/testing';

const crypto_ = new session.WebCryptoSessionCrypto();

function pem(der: ArrayBuffer): string {
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return ['-----BEGIN PRIVATE KEY-----', ...(base64.match(/.{1,64}/gu) ?? []), '-----END PRIVATE KEY-----', ''].join(
    '\n',
  );
}

/** An Ed25519 host key as a host holds it: the public half to register, and a signer. */
export async function newHostKey(): Promise<link.HostKeyPair & { readonly spki: string }> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const spki = session.toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)));
  return {
    spki,
    sign: async message =>
      new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message as BufferSource)),
  };
}

export interface Rig {
  readonly clock: DrivenClock;
  readonly daemonId: string;
  readonly accepted: link.AcceptedLink[];
  /** A handshaken client on a fresh connection. */
  client(): Promise<{
    readonly client: link.SessionClient;
    readonly ended: () => { code: number; reason: string } | undefined;
  }>;
}

/** A layer whose `link` mode is `mode`, admitting through `admit` (Gate's admission). */
export async function makeRig(
  mode: SessionMode,
  admit: (open: import('@ferretry/kernel/contract').LinkOpen) => Promise<boolean>,
  /** The dispatch under test, when it is not the library's plain `createLinkDispatch` (the kernel's per-link bus). */
  dispatch?: LinkDispatch,
): Promise<Rig> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const identity = await crypto_.importDaemonIdentity(pem(await crypto.subtle.exportKey('pkcs8', pair.privateKey)));
  const clock = fixedClock();
  const accepted: link.AcceptedLink[] = [];
  const links: LinkDispatch = dispatch ?? link.createLinkDispatch({ admit, attach: next => accepted.push(next) });
  const layer = session.createSessionLayer({
    crypto: crypto_,
    identity: { ...identity, sign: session.signingKey(crypto_, identity).sign },
    modes: () => undefined,
    linkMode: () => mode,
    dispatch: async () => {
      throw new Error('a host link dispatches no request');
    },
    sockets: { upgrade: async () => ({ outcome: 'unclaimed' }), reauthorize: () => true },
    links,
    clock,
  });
  return {
    clock,
    daemonId: identity.daemonId,
    accepted,
    client: async () => {
      const carrierLink: CarrierLink = layer.open('direct' as CarrierKey);
      const frames = new Set<(bytes: Uint8Array) => void>();
      const ends = new Set<(end: { code: number; reason: string }) => void>();
      let over = false;
      let end: { code: number; reason: string } | undefined;
      const finish = (next: { code: number; reason: string }): void => {
        if (over) return;
        over = true;
        end = next;
        for (const listener of [...ends]) listener(next);
      };
      const pull = (): void => {
        if (over) return;
        for (;;) {
          const next = carrierLink.outbound.next();
          if (next === undefined) return;
          if (isSessionEnd(next)) {
            // After the frames before it, as a socket delivers.
            const last = { code: next.code, reason: next.reason };
            queueMicrotask(() => finish(last));
            return;
          }
          const bytes = next.bytes;
          queueMicrotask(() => {
            if (!over) for (const listener of [...frames]) listener(bytes);
          });
        }
      };
      carrierLink.outbound.onReady(() => pull());
      const client = new link.SessionClient({
        crypto: crypto_,
        daemonId: identity.daemonId,
        carrier: {
          send: bytes => carrierLink.inbound(bytes),
          onFrame: listener => {
            frames.add(listener);
            return () => frames.delete(listener);
          },
          onEnd: listener => {
            ends.add(listener);
            return () => ends.delete(listener);
          },
          close: (code, reason) => {
            carrierLink.closed(reason);
            finish({ code, reason });
          },
        },
      });
      const shook = await client.handshake();
      if (!shook.ok) throw new Error(`the handshake failed: ${shook.reason}`);
      return { client, ended: () => end };
    },
  };
}

/** Wait, in real turns of the loop, for a condition; names what never arrived. */
export async function until(check: () => boolean, what: string, turns = 60_000): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    if (check()) return;
    await new Promise(resolve => (turn % 40 === 39 ? setTimeout(resolve, 1) : setImmediate(resolve)));
  }
  throw new Error(`never arrived: ${what}`);
}

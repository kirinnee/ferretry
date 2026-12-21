/**
 * HOW A BROWSER REACHES A PUBLISHER IT IS NOT PAIRED WITH, as a registry member: join with a share link, ask what a join
 * needs, and open a member request session. The carriers (the publisher's own address, the relays it published, the
 * discovered rendezvous) are Connections' (§4.8), but only as ADDRESSING AND TRANSPORT: the walk order, the deadlines,
 * the tunnel record, the device key handle and the pinned session are fixed in `@ferretry/app` or built here, so a
 * Connections implementation cannot weaken them. A refusal is final; only a transport failure advances the walk.
 *
 * With Connections off the shell offers no member carriers, so {@link noMemberTransport} answers every ask as
 * "unreachable": nothing is sent, and the share code is never spent. Connections' carriers (`memberCarriers`) keep these
 * guarantees, which are tested here against fake carriers: a leg whose dial throws
 * moves on; a refusal is final; spent-unheard is reported; 4403/401 mean the key is refused; a lease replay is a GET only;
 * a timeout closes the session. The walk-order cases (loopback, fingerprint, published relays, de-duplication) live in
 * `@ferretry/app` `memberWalk`; the real socket address and heartbeat are Connections' (its own tests).
 */

import {
  DaemonCallError,
  memberCarriers,
  type MemberCarriers,
  type MemberPublisher,
  type MemberPurpose,
  type MemberSocket,
  type MemberStep,
  memberTunnelRequest,
  memberTunnelResponse,
  memberWalk,
  RELAY_CLOSE_CODES,
  RelayClientSession,
  type RelayClientSessionDependencies,
  RelayJoinRefusedError,
  RelaySessionError,
  toBase64Url,
  WebCryptoRelayCrypto,
} from '@ferretry/app';
import type { z } from 'zod';
import {
  type JoinProofOptions,
  JoinProofOptionsSchema,
  type MemberJoinedResponse,
  MemberJoinedResponseSchema,
  type MemberJoinProof,
  type ShareLinkSeed,
} from '../../contract/wire/index.ts';
import { type MemberClient, MemberRefusedError, MemberUnreachableError } from './member-client.ts';
import type { MemberSubscription, MintedMemberKeys } from './member-keys.ts';
import type { PublicRegistrySeed } from '../features/public/public-registry.ts';

/** The carrier a session crossed. */
type MemberCarrierMethod =
  | { readonly kind: 'direct'; readonly daemonUrl: string }
  | { readonly kind: 'relay'; readonly relayUrl: string };

/** What the publisher said joining with this code needs. */
type JoinOptionsAnswer =
  | { readonly kind: 'open'; readonly why: 'first-browser' | 'owner-approved' }
  | {
      readonly kind: 'challenge';
      readonly memberLabel: string;
      readonly options: JoinProofOptions;
    };

/** What walking every carrier to join came to. */
export type JoinResult =
  | { readonly kind: 'joined'; readonly response: MemberJoinedResponse; readonly carrier: MemberCarrierMethod }
  | { readonly kind: 'refused'; readonly maybeSpentUnheard: boolean }
  | { readonly kind: 'unreachable'; readonly maybeSpentUnheard: boolean; readonly tried: number };

/** What asking every carrier what a join needs came to. */
export type JoinOptionsResult =
  | { readonly kind: 'answer'; readonly answer: JoinOptionsAnswer; readonly carrier: MemberCarrierMethod }
  | { readonly kind: 'refused' }
  | { readonly kind: 'unreachable' };

export interface MemberTransport {
  join(options: {
    readonly seed: ShareLinkSeed;
    readonly clientName: string;
    readonly keys: MintedMemberKeys;
    /** One of the person's passkeys signing the publisher's challenge; absent on a first join. */
    readonly passkey?: MemberJoinProof;
  }): Promise<JoinResult>;
  joinOptions(options: { readonly seed: ShareLinkSeed; readonly keys: MintedMemberKeys }): Promise<JoinOptionsResult>;
  openClient(subscription: MemberSubscription): Promise<MemberClient>;
}

/** The transport of a build the shell offers none to: every publisher is unreachable, and nothing is sent. */
export const noMemberTransport: MemberTransport = {
  join: () => Promise.resolve({ kind: 'unreachable', maybeSpentUnheard: false, tried: 0 }),
  joinOptions: () => Promise.resolve({ kind: 'unreachable' }),
  openClient: () => Promise.reject(new MemberUnreachableError(0)),
};

// ─── the transport over the shell's member carriers ──────────────────────────────────────────────────────────────

const MEMBER_REQUEST_TIMEOUT_MS = 30_000;

/** The persisted publisher address is ALWAYS the publisher's own, never the address of the step that reached it. */
const methodOf = (step: MemberStep, publisher: MemberPublisher): MemberCarrierMethod =>
  step.kind === 'direct'
    ? { kind: 'direct', daemonUrl: publisher.daemonUrl }
    : { kind: 'relay', relayUrl: step.address };

const publisherOf = (seed: Pick<ShareLinkSeed, 'daemonId' | 'daemonUrl'>): MemberPublisher => ({
  daemonId: seed.daemonId,
  daemonUrl: seed.daemonUrl,
});

/** The session a walk builds over a socket; replaced only by tests. */
export type MemberSessionFactory = (dependencies: RelayClientSessionDependencies) => RelayClientSession;

const walkOf = async (
  carriers: MemberCarriers,
  publisher: MemberPublisher,
  purpose: MemberPurpose,
): Promise<readonly MemberStep[]> =>
  memberWalk(publisher, purpose, { rendezvousUrl: await carriers.rendezvous().catch(() => undefined) });

/** What a session that was walked came to, read from the session this half built and from nothing else. */
type Settlement<T> =
  | { readonly kind: 'pending' }
  | { readonly kind: 'value'; readonly value: T }
  | { readonly kind: 'failed'; readonly reason: unknown };

/** The socket and session of the attempt in flight, kept where the walk's cleanup can reach them even if building threw. */
interface Held {
  socket?: MemberSocket;
  session?: RelayClientSession;
}

/**
 * ONE ATTEMPT ON ONE CARRIER, decided by the session this half built (R2-S1). The carrier's `drive` runs the heartbeat
 * and the deadline, but this half does not trust it to:
 *  - it holds `drive` to its OWN deadline timer (`step.deadlineMs`): on expiry the session and the socket are closed and
 *    the attempt is a transport failure, so a carrier that ignores the value cannot hang the walk; and it does not wait
 *    for `drive` once the session itself has settled (`drive` is still called: it wires the socket's handlers);
 *  - the outcome is what the session settled with, never what `drive` resolved or rejected with: a refusal the session
 *    sealed stays a refusal if `drive` wraps the error, and a value `drive` made up is not a join;
 *  - the socket is kept in `held` BEFORE the session is built, so a build that throws still closes what the carrier opened.
 * Resolves with the settled value, or throws the session's own reason (or a transport failure when it never settled).
 */
async function attemptOver<T>(
  carriers: MemberCarriers,
  crypto: WebCryptoRelayCrypto,
  sessionOf: MemberSessionFactory,
  held: Held,
  step: MemberStep,
  daemonId: string,
  mode: RelayClientSessionDependencies['mode'],
  settledOf: (session: RelayClientSession) => Promise<T>,
  keepAlive: boolean,
): Promise<{ readonly value: T; readonly session: RelayClientSession }> {
  const socket = carriers.dial(step.kind, step.address, daemonId);
  held.socket = socket;
  const session = sessionOf({ crypto, daemonId, mode, socket });
  held.session = session;
  const settled = settledOf(session);
  const box: { current: Settlement<T> } = { current: { kind: 'pending' } };
  settled.then(
    value => {
      box.current = { kind: 'value', value };
    },
    (reason: unknown) => {
      box.current = { kind: 'failed', reason };
    },
  );
  const over = settled.then(
    () => undefined,
    () => undefined,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>(resolve => {
    timer = setTimeout(resolve, step.deadlineMs);
  });
  const driven = (async (): Promise<void> => {
    try {
      await carriers.drive({ kind: step.kind, socket, session, settled, keepAlive, deadlineMs: step.deadlineMs });
    } catch {
      // What `drive` rejected with is not trusted: the session says how it ended.
    }
  })();
  try {
    // The attempt is over when the session says so, when `drive` returns, or when the deadline passes: a `drive` that
    // returns late (it keeps its own cleanup, or runs to the session's end) never makes a settled session wait it out.
    await Promise.race([driven, expired, over]);
  } finally {
    clearTimeout(timer);
  }
  const outcome = box.current;
  if (outcome.kind === 'value') return { value: outcome.value, session };
  if (outcome.kind === 'failed') throw outcome.reason;
  session.close('this carrier did not finish the session in time');
  socket.close(1000, 'this carrier did not finish the session in time');
  throw new RelaySessionError('the session did not settle on this carrier', RELAY_CLOSE_CODES.protocolError);
}

/** The join, `join-options` and member session walks over `carriers` (today's `relay-join.ts` and `member-client.ts`). */
export function memberTransportOver(
  carriers: MemberCarriers,
  crypto: WebCryptoRelayCrypto,
  sessionOf: MemberSessionFactory = dependencies => new RelayClientSession(dependencies),
): MemberTransport {
  return {
    async join({ seed, clientName, keys, passkey }) {
      const publisher = publisherOf(seed);
      const steps = await walkOf(carriers, publisher, 'join');
      const key = crypto.deviceKeyHandle(keys.signingKey);
      let spentUnheard = false;
      for (const step of steps) {
        const held: Held = {};
        try {
          const { value: outcome } = await attemptOver(
            carriers,
            crypto,
            sessionOf,
            held,
            step,
            seed.daemonId,
            {
              kind: 'join',
              code: seed.code,
              clientName,
              memberKey: keys.publicKey,
              boxKey: keys.boxKey,
              key,
              ...(passkey === undefined ? {} : { passkey }),
            },
            session => session.joined(),
            false,
          );
          if (outcome.kind !== 'joined') throw new RelaySessionError('the publisher did not join this browser', 1006);
          const response = MemberJoinedResponseSchema.parse(outcome.response);
          held.socket?.close(1000, 'this join attempt is complete');
          return { kind: 'joined', response, carrier: methodOf(step, publisher) };
        } catch (reason) {
          // A dial that threw opened nothing and sent nothing: the walk simply moves on.
          held.socket?.close(1000, 'this join attempt is over');
          if (reason instanceof RelayJoinRefusedError) return { kind: 'refused', maybeSpentUnheard: spentUnheard };
          // The `join` record crossed and the session ended before the answer: the share may have been spent unheard.
          if (held.session?.credentialSent() === true) spentUnheard = true;
        }
      }
      return { kind: 'unreachable', maybeSpentUnheard: spentUnheard, tried: steps.length };
    },

    async joinOptions({ seed, keys }) {
      const publisher = publisherOf(seed);
      const key = crypto.deviceKeyHandle(keys.signingKey);
      for (const step of await walkOf(carriers, publisher, 'join')) {
        const held: Held = {};
        try {
          const { value: outcome } = await attemptOver(
            carriers,
            crypto,
            sessionOf,
            held,
            step,
            seed.daemonId,
            {
              kind: 'join-options',
              code: seed.code,
              memberKey: keys.publicKey,
              origin: globalThis.location?.origin ?? '',
              key,
            },
            session => session.joined(),
            false,
          );
          held.socket?.close(1000, 'this join-options attempt is complete');
          const answer: JoinOptionsAnswer =
            outcome.kind === 'challenge'
              ? {
                  kind: 'challenge',
                  memberLabel: outcome.memberLabel,
                  options: JoinProofOptionsSchema.parse(outcome.options),
                }
              : (outcome as JoinOptionsAnswer);
          return { kind: 'answer', answer, carrier: methodOf(step, publisher) };
        } catch (reason) {
          held.socket?.close(1000, 'this join-options attempt is over');
          if (reason instanceof RelayJoinRefusedError) return { kind: 'refused' };
        }
      }
      return { kind: 'unreachable' };
    },

    openClient(subscription) {
      return Promise.resolve(openMemberClientOver(carriers, crypto, subscription, sessionOf));
    },
  };
}

const keyGone = (error: DaemonCallError): boolean => error.status === 401 && error.code === 'unauthorized';

/** A member request session over `subscription`'s publisher. Opens nothing until the first request. */
function openMemberClientOver(
  carriers: MemberCarriers,
  crypto: WebCryptoRelayCrypto,
  subscription: MemberSubscription,
  sessionOf: MemberSessionFactory,
): MemberClient {
  const key = crypto.deviceKeyHandle(subscription.signingKey);
  return openReadClientOver(
    carriers,
    crypto,
    subscription,
    appSession => ({ kind: 'member', member: { keyId: subscription.keyId, key, appSession } }),
    sessionOf,
  );
}

/** A guest uses the same pinned session walk, deadlines and GET lease replay, without making a key. */
export function guestClientOver(
  carriers: MemberCarriers,
  crypto: WebCryptoRelayCrypto,
  seed: PublicRegistrySeed,
  sessionOf: MemberSessionFactory = dependencies => new RelayClientSession(dependencies),
): MemberClient {
  return openReadClientOver(
    carriers,
    crypto,
    seed,
    appSession =>
      // Unit K extends the shell's mode union. This local boundary is removed when its types land.
      ({
        kind: 'guest',
        guest: { registryId: seed.registryId, appSession },
      }) as unknown as RelayClientSessionDependencies['mode'],
    sessionOf,
  );
}

export function currentGuestClient(seed: PublicRegistrySeed): Promise<MemberClient> {
  const carriers = memberCarriers();
  return carriers === undefined
    ? Promise.reject(new MemberUnreachableError(0))
    : Promise.resolve(guestClientOver(carriers, new WebCryptoRelayCrypto(), seed));
}

function openReadClientOver(
  carriers: MemberCarriers,
  crypto: WebCryptoRelayCrypto,
  subscription: MemberPublisher,
  mode: (appSession: string) => RelayClientSessionDependencies['mode'],
  sessionOf: MemberSessionFactory,
): MemberClient {
  const appSession = toBase64Url(crypto.randomBytes(APP_SESSION_BYTES));
  let current: Promise<RelayClientSession> | undefined;
  let closed = false;

  const walk = async (): Promise<RelayClientSession> => {
    const steps = await walkOf(carriers, subscription, 'member');
    for (const step of steps) {
      const held: Held = {};
      try {
        const { session } = await attemptOver(
          carriers,
          crypto,
          sessionOf,
          held,
          step,
          subscription.daemonId,
          mode(appSession),
          opened => opened.ready(),
          true,
        );
        return session;
      } catch (reason) {
        // A dial that threw opened nothing: the walk moves on. A rejected key is final.
        held.socket?.close(1000, 'this member session attempt is over');
        if (reason instanceof RelaySessionError && reason.code === AUTH_REJECTED) throw new MemberRefusedError();
      }
    }
    throw new MemberUnreachableError(steps.length);
  };

  const session = async (): Promise<RelayClientSession> => {
    if (closed) throw new MemberUnreachableError(0);
    const found = current === undefined ? undefined : await current;
    if (found?.live() === true) return found;
    const opening = walk();
    current = opening;
    try {
      return await opening;
    } catch (reason) {
      if (current === opening) current = undefined;
      throw reason;
    }
  };

  const send = async (path: string, init: RequestInit, carrying: RelayClientSession): Promise<Response> => {
    const record = memberTunnelRequest(new URL(path, subscription.daemonUrl).toString(), init);
    const signal = AbortSignal.timeout(MEMBER_REQUEST_TIMEOUT_MS);
    try {
      return memberTunnelResponse(await carrying.request(record, signal));
    } catch (reason) {
      if (signal.aborted) carrying.close('the publisher did not answer a request in time');
      if (reason instanceof RelaySessionError && reason.code === AUTH_REJECTED) throw new MemberRefusedError();
      throw reason;
    }
  };

  return {
    async request<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
      let carrying = await session();
      let response: Response;
      try {
        response = await send(path, init, carrying);
      } catch (reason) {
        // A lease that ran out is not a failure: a read is simply asked again on a fresh session.
        const expired =
          reason instanceof RelaySessionError &&
          reason.code === LEASE_ENDED &&
          (init.method ?? 'GET').toUpperCase() === 'GET';
        if (!expired) throw reason;
        carrying = await session();
        response = await send(path, init, carrying);
      }
      if (!response.ok) {
        const error = await errorOf(response);
        // This response was carried INSIDE the verified session, unlike a socket's 4403 close.
        if (keyGone(error)) throw new MemberRefusedError(true);
        throw error;
      }
      if (response.status === 204) return schema.parse(undefined);
      return schema.parse(await response.json());
    },
    close(): void {
      closed = true;
      const opened = current;
      current = undefined;
      void opened?.then(
        live => {
          live.close('the member left this publisher');
        },
        () => undefined,
      );
    },
  };
}

/** The member transport the shell offers, or {@link noMemberTransport} (fail closed) when it offers none. */
export function currentMemberTransport(
  crypto: () => WebCryptoRelayCrypto = () => new WebCryptoRelayCrypto(),
): MemberTransport {
  const carriers = memberCarriers();
  return carriers === undefined ? noMemberTransport : memberTransportOver(carriers, crypto());
}

/** The close the publisher answers an unknown member key with, and the one a ended access lease ends a session with. */
const AUTH_REJECTED = RELAY_CLOSE_CODES.authRejected;
const LEASE_ENDED = 4441;
/** Bytes of the per-tab app-session id a member session names itself with. */
const APP_SESSION_BYTES = 16;

/** The publisher's own refusal as the shell's one error; its `{ error, code }` body says what went wrong. */
const errorOf = async (response: Response): Promise<DaemonCallError> => {
  let candidate: unknown;
  try {
    candidate = await response.json();
  } catch {
    candidate = undefined;
  }
  const body = (typeof candidate === 'object' && candidate !== null ? candidate : {}) as {
    error?: unknown;
    code?: unknown;
  };
  const message = typeof body.error === 'string' ? body.error : `the publisher answered ${String(response.status)}`;
  return new DaemonCallError(response.status, typeof body.code === 'string' ? body.code : '', message, candidate);
};

/**
 * REGISTRIES, COMPOSED AS THE DAEMON COMPOSES IT, for host-level tests (§3.9, §7.8).
 *
 * The real `daemon/index.ts` half is built by the kernel's `testHost` with Gate's, Access's, Vault's and Connections'
 * own contract fakes, so its routes, jobs, state files and events run as they do under the kernel. Two production
 * pieces of the kernel are then put in front of the SAME half:
 * - the kernel's `Dispatcher` (`@ferretry/kernel/host`), which sends a member principal to the member table only;
 * - the kernel's session layer (`createSessionLayer`), driven by a browser end speaking the real records over real
 *   WebCrypto, with Registries' own `session.modes:member` provider as the only mode.
 *
 * Fakes are only what Registries does not own: who is calling (Gate's StandInAdmission), the passkey verifier, the
 * clock, and the daemon's identity (`kernel.identity` / `kernel.signer`), which the half is given here over a real
 * Ed25519 key so every signature it makes is checked by the real verifier.
 */
import {
  type Admission,
  type AdmissionDecision,
  type InventoryEntry,
  type InventorySurfaces,
  type ScopedRoute,
  type AdmissionInput,
  type ApiRequest,
  type ApiResponse,
  type CallStanding,
  type CarrierKey,
  type CarrierLink,
  type CarrierPeer,
  errorResponse,
  type FerretId,
  isSessionEnd,
  type MemberStanding,
  type SessionEnd,
  type SessionMode,
  type PublicWebPort,
} from '@ferretry/kernel/contract';
import { Dispatcher, type MountedMemberRoute, type MountedRoute, session } from '@ferretry/kernel/host';
import { type DrivenClock, fixedClock, type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  deviceStanding,
  FakeGate,
  ferretStanding,
  ownerStanding,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import type { CapabilityGrants, CredentialProvider } from '@ferretry/core-gate/contract';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import type { Instant } from '@ferretry/std';
import type { SealedDocumentsApi } from '@ferretry/core-vault/contract';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { fakeAccess } from '@ferretry/plugin-access/contract/testing';
import type { PasskeyVerifier } from '@ferretry/plugin-access/contract';
import { fakeConnections } from '@ferretry/plugin-connections/contract/testing';
import {
  type ConnectionAdvertisement,
  HOSTED_APP_ORIGIN,
  type PublishedCarriers,
} from '@ferretry/plugin-connections/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import {
  RegistryItems,
  RegistryParts,
  type RegistryPartProvider,
  type RegistryMcpProvider,
  type McpSourceServer,
} from '../../contract/items/index.ts';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import registriesDaemon from '../../daemon/index.ts';
import manifest from '../../manifest.ts';

import type { RegistrySigningIdentity } from '../../daemon/lib/relay-wire/signatures.ts';
import {
  registryLinkSignedBytes,
  registryManifestSignedBytes,
  registryVersionsSignedBytes,
} from '../../contract/wire/index.ts';
import { WebCryptoSessionCrypto as RegistryWireCrypto, toBase64Url } from '../../worker/src/kernel-wire/index.ts';

const kernelCrypto = new session.WebCryptoSessionCrypto();
const wireCrypto = new RegistryWireCrypto();

/** The one origin a member ceremony may run on: the hosted app Connections names. */
export const APP_ORIGIN: string = HOSTED_APP_ORIGIN;
export const LOOPBACK_URL = 'http://127.0.0.1:4141';
export const DISCOVERED_RELAY = 'wss://relay.ferretry.test/v1/daemon';
const START = '2026-11-07T09:00:00.000Z';
export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

function toPem(der: ArrayBuffer | Uint8Array): string {
  const bytes = der instanceof Uint8Array ? der : new Uint8Array(der);
  const base64 = btoa(String.fromCharCode(...bytes));
  return ['-----BEGIN PRIVATE KEY-----', ...(base64.match(/.{1,64}/gu) ?? []), '-----END PRIVATE KEY-----', ''].join(
    '\n',
  );
}

/** An accepting WebAuthn verifier: a member passkey ceremony is not what these tests are about. */
export const CREDENTIAL = new TextEncoder().encode('credential-one');
function acceptingVerifier(): PasskeyVerifier & { refuse: boolean; counter: number } {
  const verifier = {
    refuse: false,
    counter: 0,
    verifyRegistration: async (input: Parameters<PasskeyVerifier['verifyRegistration']>[0]) =>
      verifier.refuse
        ? ({ ok: false, reason: 'refused by the test' } as const)
        : ({
            ok: true,
            value: {
              credentialId: CREDENTIAL,
              algorithm: -7 as const,
              publicKeySpki: new Uint8Array(91).fill(4),
              signCount: 0,
              origin: input.allowedOrigins[0] ?? APP_ORIGIN,
            },
          } as const),
    verifyAssertion: async (input: Parameters<PasskeyVerifier['verifyAssertion']>[0]) =>
      verifier.refuse
        ? ({ ok: false, reason: 'refused by the test' } as const)
        : ({
            ok: true,
            value: { signCount: ++verifier.counter, origin: input.allowedOrigins[0] ?? APP_ORIGIN },
          } as const),
  };
  return verifier;
}

/** Who a test-host caller is, as Gate would stand them; the device's step-up the test controls. */
interface Callers {
  /** The device's own grants and whether it presented a step-up. */
  device: { grants: CapabilityGrants; stepUp: boolean };
  /** Acts a fresh passkey proof is held for: each is claimable ONCE (Gate's atomic claim). */
  readonly fresh: Set<string>;
  /** Every claim asked, in order, and whether it was granted. */
  readonly claims: { readonly act: string; readonly granted: boolean }[];
  /** Every member admission asked, in order: the path and the principal's session. */
  readonly memberAdmissions: { readonly path: string; readonly session: string }[];
}

function standingOf(request: ApiRequest, callers: Callers): CallStanding | undefined {
  const principal = request.principal;
  if (principal?.kind === 'device') {
    const base = deviceStanding(principal.holder, callers.device.grants, callers.device.stepUp);
    return {
      ...base,
      governance: {
        governed: true,
        decide: () => ({ allowed: true, refusal: 'granted' }),
      } as CallStanding['governance'],
      claimFreshStepUp: ((act: string) => {
        const granted = callers.fresh.delete(act);
        callers.claims.push({ act, granted });
        return granted;
      }) as CallStanding['claimFreshStepUp'],
    };
  }
  if (principal !== undefined) return undefined;
  if (request.arrival.kind !== 'local') return undefined;
  // The test host's arrival: a ferret is the privileged local caller, the owner the plain one.
  return request.arrival.privileged ? ferretStanding('F1936' as FerretId) : ownerStanding('ui');
}

/**
 * Gate's StandInAdmission for the main table, and for the member table a stand-in that decides NOTHING but who the
 * principal is: Gate's real `admitMember` is not on rebuild/5.0 yet, and a stand-in that refused a locked or gone
 * key itself would hide whether Registries' own handlers do. So every member row test below proves Registries.
 */
class RegistryAdmission implements Admission {
  readonly #main: StandInAdmission;
  constructor(
    private readonly callers: Callers,
    private readonly provider: () => CredentialProvider | undefined,
    private readonly now: () => Instant,
  ) {
    this.#main = new StandInAdmission(request => standingOf(request, callers));
  }

  admit(input: AdmissionInput & { readonly table: 'route' | 'socket' | 'tool' }): AdmissionDecision {
    return this.#main.admit(input);
  }

  readmit(_request: ApiRequest, _descriptor: ScopedRoute): boolean {
    return this.#main.readmit();
  }

  inventory(
    request: ApiRequest,
    entries: readonly InventoryEntry[],
    _surfaces: InventorySurfaces,
  ): readonly InventoryEntry[] {
    return this.#main.inventory(request, entries);
  }

  admitMember(input: AdmissionInput & { readonly table: 'member' }): AdmissionDecision<MemberStanding> {
    const principal = input.request.principal;
    if (principal?.kind !== 'member' && principal?.kind !== 'guest')
      return { outcome: 'refused', response: errorResponse(403, 'Member routes are for members.', 'forbidden') };
    this.callers.memberAdmissions.push({ path: input.request.path, session: principal.session });
    const member = this.provider()?.standing(principal.holder, this.now());
    return {
      outcome: 'admitted',
      standing: { principal, member, session: principal.session } as unknown as MemberStanding,
      actor: 'owner-tools',
    };
  }
}

interface RegistryHalf {
  readonly routes: Record<string, (call: never) => Promise<ApiResponse>>;
  readonly memberRoutes: Record<string, (call: never) => Promise<ApiResponse>>;
  readonly hooks: {
    readonly 'credentials:member': CredentialProvider;
    readonly 'session.modes:member': SessionMode;
    readonly 'session.modes:guest': SessionMode;
  };
}

export interface RegistryFixtureOptions {
  readonly parts?: readonly RegistryPartProvider[];
  readonly projects?: ProjectsApi;
  readonly runtimeApi?: RuntimesApi;
  /** What Connections advertises; `undefined` = Connections is off. */
  readonly advertisement?: ConnectionAdvertisement | undefined;
  readonly carriers?: PublishedCarriers;
  /** `registries.yaml` `memberUnlockDays`; absent = the default. */
  readonly memberUnlockDays?: number;
  /** Leave the `member` mode out of the session layer (a daemon with no bound member side). */
  readonly noMemberMode?: boolean;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly fetch?: (url: URL, init?: RequestInit) => Response | Promise<Response>;
  readonly publicWeb?: PublicWebPort;
  /** The runtimes the MCP item provider names as install targets (with `mcp`); absent = none. */
  readonly runtimes?: readonly { id: string; name: string; profile: string; harness: string }[];
  /** MCP servers the MCP item provider lists; absent = MCP is off. */
  readonly mcp?: McpSourceServer[];
  /** More plugins beside Registries. */
  readonly plugins?: readonly unknown[];
  /** The sealed-documents port Registries is given; absent = Vault's fake. */
  readonly sealed?: SealedDocumentsApi;
  /** The effective contract hash the host answers each package; absent = `unhashed`. */
  readonly contractHash?: (id: string, surface?: 'member') => string;
}

/**
 * The MCP plugin as Registries meets it: one `registry.items:mcp` provider over servers the test edits. Reading the
 * inventory is all an item needs to be frozen; installing into a runtime or a project is refused here.
 */
function mcpItems(
  servers: McpSourceServer[],
  runtimes: readonly { id: string; name: string; profile: string; harness: string }[] = [],
) {
  const refuse = async (): Promise<never> => {
    throw new Error('the test MCP provider installs nothing');
  };
  const provider: RegistryMcpProvider = {
    kind: 'mcp',
    sources: async () => servers,
    projectRoots: async () => [],
    project: { read: refuse, replace: refuse } as never,
    runtime: {
      runtimes: async () => ({ runtimes }),
      profiles: async () => ({ profiles: runtimes.map(runtime => ({ name: runtime.profile })) }),
      storedComponent: async () => undefined,
      propose: refuse,
      apply: refuse,
      installRegistryItem: refuse,
    },
  };
  const manifest = definePlugin({
    id: 'mcp',
    title: 'MCP',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['item'],
    hooks: { takes: [{ hook: RegistryItems, key: 'mcp' }] },
  });
  return implementDaemon(manifest, { build: () => ({ hooks: { 'registry.items:mcp': provider } }) as never });
}

function partItems(providers: readonly RegistryPartProvider[]) {
  const manifest = definePlugin({
    id: 'test-parts',
    title: 'Test parts',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['item'],
    hooks: { takes: providers.map(provider => ({ hook: RegistryParts, key: provider.kind })) },
  });
  return implementDaemon(manifest, {
    build: () =>
      ({
        hooks: Object.fromEntries(providers.map(provider => [`registry.parts:${provider.kind}`, provider])),
      }) as never,
  });
}

/** An MCP component server, the one kind whose harness a shared item carries. */
export const mcpServer = (name: string, args: readonly string[] = ['-y', name]): McpSourceServer => ({
  id: `id-component-${name}`,
  name,
  scope: 'component',
  harness: 'claude',
  declaration: null,
  component: { command: 'npx', args, env: {}, harness: 'claude' },
});

export const LOOPBACK_ADVERTISEMENT: ConnectionAdvertisement = {
  advertisement: { kind: 'local-only', url: LOOPBACK_URL },
  discoveredRelayUrl: DISCOVERED_RELAY,
  port: 4141,
  appOrigin: HOSTED_APP_ORIGIN,
  allowedOrigins: [HOSTED_APP_ORIGIN],
};

export interface RegistryFixture {
  readonly host: TestHost;
  readonly half: RegistryHalf;
  readonly clock: DrivenClock;
  readonly daemonId: string;
  readonly gate: FakeGate;
  readonly vault: FakeVault;
  readonly callers: Callers;
  readonly verifier: ReturnType<typeof acceptingVerifier>;
  readonly dispatcher: Dispatcher;
  readonly layer: session.SessionLayerHost;
  /** Every request the session layer handed the kernel's dispatcher. */
  readonly dispatched: ApiRequest[];
  /** Runs at the instant the session layer is told a member's session is revoked, before that session closes. */
  readonly closing: { onRevoked?: () => void };
  /** Turn Connections off (or back on) after build. */
  setAdvertisement(next: ConnectionAdvertisement | undefined): void;
  /** Open one session on a carrier, as a carrier would. */
  open(carrier?: string, peer?: CarrierPeer): BrowserEnd;
}

export async function registriesFixture(options: RegistryFixtureOptions = {}): Promise<RegistryFixture> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const pem = toPem(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const kernelIdentity = await kernelCrypto.importDaemonIdentity(pem);
  const wireIdentity = await wireCrypto.importDaemonIdentity(pem);
  if (kernelIdentity.daemonId !== wireIdentity.daemonId) throw new Error('one key, one daemon id');
  const signer: RegistrySigningIdentity['signer'] = {
    signRegistry: async ({ kind, canonical }) => {
      const digest = await wireCrypto.sha256(canonical);
      const message =
        kind === 'manifest'
          ? registryManifestSignedBytes(digest)
          : kind === 'versions'
            ? registryVersionsSignedBytes(digest)
            : registryLinkSignedBytes(digest);
      return {
        daemonId: wireIdentity.daemonId,
        publicKey: toBase64Url(wireIdentity.publicKeySpki),
        signature: toBase64Url(await wireCrypto.signEd25519(wireIdentity.privateKey, message)),
      };
    },
  };
  const clock = fixedClock(START);
  const gate = new FakeGate();
  const vault = new FakeVault();
  const verifier = acceptingVerifier();
  const access = fakeAccess({ passkeys: verifier });
  let advertisement = 'advertisement' in options ? options.advertisement : LOOPBACK_ADVERTISEMENT;
  const connections = Object.assign(fakeConnections(options.carriers ?? [{ kind: 'direct', url: LOOPBACK_URL }]), {
    advertisement: () => advertisement,
  });
  const callers: Callers = {
    device: { grants: FULL_DEVICE_GRANTS, stepUp: false },
    fresh: new Set(),
    claims: [],
    memberAdmissions: [],
  };
  let half: RegistryHalf | undefined;
  const admission = new RegistryAdmission(
    callers,
    () => half?.hooks['credentials:member'],
    () => clock.now(),
  );
  const composed = {
    ...registriesDaemon,
    build: (ctx: Parameters<NonNullable<typeof registriesDaemon.build>>[0]) => {
      const built = registriesDaemon.build?.({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          identity: { ...ctx.kernel.identity, daemonId: wireIdentity.daemonId, daemonName: 'Publisher' },
          signer,
        } as typeof ctx.kernel,
      });
      half = built as unknown as RegistryHalf;
      return built as NonNullable<typeof built>;
    },
  };
  const host = await testHost({
    plugins: [
      ...(options.mcp === undefined ? [] : [mcpItems(options.mcp, options.runtimes) as never]),
      ...(options.parts === undefined ? [] : [partItems(options.parts) as never]),
      composed as never,
      ...((options.plugins ?? []) as never[]),
    ],
    fakes: { access, gate, vault, sealed: options.sealed ?? new FakeSealedDocuments() },
    uses: {
      connections,
      ...(options.projects === undefined ? {} : { projects: options.projects }),
      ...(options.runtimeApi === undefined ? {} : { runtimes: options.runtimeApi }),
    },
    gate: admission,
    clock,
    ...(options.contractHash === undefined ? {} : { contractHash: options.contractHash }),
    ...(options.config === undefined && options.memberUnlockDays === undefined
      ? {}
      : {
          config: {
            ...(options.memberUnlockDays === undefined
              ? {}
              : { 'registries.yaml': { memberUnlockDays: options.memberUnlockDays } }),
            ...options.config,
          },
        }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.publicWeb === undefined ? {} : { publicWeb: options.publicWeb }),
  });
  if (half === undefined) throw new Error('the Registries half was not built');
  const built = half;
  const owner = { plugin: 'registry' as never, title: manifest.title, serving: () => ({ kind: 'serving' }) as const };
  const dispatcher = new Dispatcher(
    { admission: () => admission, outputGuard: () => undefined, version: manifest.version },
    {
      routes: manifest.actions.routes.map(
        route => ({ ...route, owner, handle: built.routes[route.key] }) as unknown as MountedRoute,
      ),
      sockets: [],
      memberRoutes: manifest.actions.memberRoutes.map(
        route => ({ ...route, owner, handle: built.memberRoutes[route.key] }) as unknown as MountedMemberRoute,
      ),
    },
  );
  const dispatched: ApiRequest[] = [];
  const closing: { onRevoked?: () => void } = {};
  const layer = session.createSessionLayer({
    crypto: kernelCrypto,
    identity: { ...kernelIdentity, sign: session.signingKey(kernelCrypto, kernelIdentity).sign },
    modes: key => {
      if ((key !== 'member' && key !== 'guest') || options.noMemberMode === true) return undefined;
      const mode = built.hooks[key === 'guest' ? 'session.modes:guest' : 'session.modes:member'];
      return {
        ...mode,
        watch: (holder, watch) =>
          mode.watch?.(holder, {
            ...watch,
            revoked: () => {
              closing.onRevoked?.();
              watch.revoked();
            },
          }),
      };
    },
    dispatch: async request => {
      dispatched.push(request);
      return await dispatcher.dispatch(request);
    },
    sockets: { upgrade: async () => ({ outcome: 'unclaimed' }), reauthorize: () => true },
    clock: clock as never,
  });
  // Load the member projection, as the boot job does.
  await host.runJob('registries-load-members');
  return {
    host,
    half: built,
    clock,
    daemonId: wireIdentity.daemonId,
    gate,
    vault,
    callers,
    verifier,
    dispatcher,
    layer,
    dispatched,
    closing,
    setAdvertisement: next => {
      advertisement = next;
    },
    open: (carrier = 'relay', peer) => {
      const link = layer.open(carrier as CarrierKey, peer);
      return new BrowserEnd(link, wireIdentity.daemonId);
    },
  };
}

// ─── the owner's side, through the test host ─────────────────────────────────────────────────────────────────────

export async function makeRegistry(fx: RegistryFixture, name = 'Team'): Promise<string> {
  const made = await fx.host.request('POST', '/v1/registries', { body: { name } });
  if (made.status !== 201) throw new Error(`registry: ${made.status} ${made.body}`);
  return made.json<{ id: string }>().id;
}

export interface MintOptions {
  readonly registryIds: readonly string[];
  readonly member?: { kind: 'new'; label: string } | { kind: 'existing'; memberId: string };
  readonly uses?: { kind: 'single' } | { kind: 'multi'; cap: number };
  readonly newPasskey?: boolean;
  readonly expiresIn?: '15m' | '1h' | '3h' | '8h' | '1d';
}

let mintCount = 0;
export async function mintShare(
  fx: RegistryFixture,
  mint: MintOptions,
): Promise<{ code: string; shareId: string; body: Record<string, unknown> }> {
  const minted = await fx.host.request('POST', '/v1/registry-shares', {
    body: {
      registryIds: mint.registryIds,
      member: mint.member ?? { kind: 'new', label: `Member ${String(++mintCount)}` },
      expiresIn: mint.expiresIn ?? '1h',
      uses: mint.uses ?? { kind: 'single' },
      ...(mint.newPasskey === undefined ? {} : { newPasskey: mint.newPasskey }),
    },
  });
  if (minted.status !== 201) throw new Error(`share: ${minted.status} ${minted.body}`);
  const body = minted.json<Record<string, unknown>>();
  const share = body.share as { id?: string; shareId?: string } | undefined;
  return { code: String(body.code), shareId: String(share?.id ?? share?.shareId ?? body.shareId), body };
}

// ─── the browser's side ──────────────────────────────────────────────────────────────────────────────────────────

const settle = async (rounds = 20): Promise<void> => {
  for (let round = 0; round < rounds; round += 1) await new Promise(resolve => setImmediate(resolve));
};

/** Quiet rounds (about 6 ms each: the session's real crypto answers on its own threads, which no count of loop turns covers) after which a pump with nothing to wait for takes the daemon to be done. */
const QUIET_ROUNDS = 6;
/** Quiet rounds a pump that waits for a reply the daemon must send allows before it calls the reply lost. */
const WAIT_ROUNDS = 4_000;

export const BOX_KEY = toBase64Url(new Uint8Array(32).fill(7));
export const CLIENT_NAME = 'Firefox on a Mac';

/** A browser's member key pair. */
export interface Browser {
  readonly memberKey: string;
  readonly privateKey: CryptoKey;
  readonly appSession: string;
}

export async function browser(): Promise<Browser> {
  const key = await kernelCrypto.generateDeviceKey();
  return {
    memberKey: session.toBase64Url(key.publicKeySpki),
    privateKey: key.privateKey,
    appSession: session.toBase64Url(kernelCrypto.randomBytes(16)),
  };
}

/** One received record: its parsed shape and its plaintext size. */
export interface Received {
  readonly message: Record<string, unknown>;
  readonly bytes: number;
  readonly text: string;
}

/** The browser's end of one session over one carrier link: hs1/hs2, then sealed records, as the app speaks them. */
export class BrowserEnd {
  readonly records: Received[] = [];
  /** Every frame's bytes as the carrier (and so a relay) saw them. */
  readonly wire: Uint8Array[] = [];
  end: SessionEnd | undefined;
  /** The carrier's public teardown, separate from the authenticated daemon verdict. */
  carrierEnd: SessionEnd | undefined;
  #channel: session.ChannelState | undefined;
  #transcript: Uint8Array | undefined;
  #hello: session.SessionFrame | undefined;
  readonly #sessionId: session.SessionId;

  constructor(
    readonly link: CarrierLink,
    readonly daemonId: string,
  ) {
    const id = session.sessionIdFromBytes(kernelCrypto.randomBytes(16));
    if (id === null) throw new Error('session id');
    this.#sessionId = id;
  }

  get transcript(): Uint8Array {
    if (this.#transcript === undefined) throw new Error('not keyed');
    return this.#transcript;
  }

  async handshake(): Promise<this> {
    const pending = await session.startClientHandshake(kernelCrypto, this.#sessionId, this.daemonId);
    this.#deliver(
      session.encodeFrame({
        kind: session.FRAME_KINDS.handshake,
        sessionId: this.#sessionId,
        sequence: 0,
        payload: session.utf8Bytes(JSON.stringify(pending.hello)),
      }),
    );
    await this.pump(() => this.#hello !== undefined);
    const frame = this.#hello;
    if (frame === undefined) throw new Error('no daemon hello');
    const hello = session.decodeDaemonHello(frame.payload);
    if (hello === null) throw new Error('daemon hello unreadable');
    const done = await session.completeClientHandshake(kernelCrypto, pending, hello);
    if (!done.ok) throw new Error(done.reason);
    this.#channel = session.openChannel(this.#sessionId, done.keys, 'client');
    this.#transcript = done.keys.transcriptHash;
    return this;
  }

  #deliver(bytes: Uint8Array): void {
    this.wire.push(Uint8Array.from(bytes));
    this.link.inbound(bytes);
  }

  async send(record: Record<string, unknown>): Promise<void> {
    const channel = this.#channel;
    if (channel === undefined) throw new Error('not keyed');
    const sealed = await session.sealRecord(kernelCrypto, channel, session.utf8Bytes(JSON.stringify(record)));
    if (!sealed.ok) throw new Error(sealed.reason);
    this.#channel = sealed.state;
    this.#deliver(session.encodeFrame(sealed.frame));
  }

  async sign(who: Browser, message: Uint8Array): Promise<string> {
    return await session.signDeviceProof(kernelCrypto, kernelCrypto.deviceKeyHandle(who.privateKey), message);
  }

  async join(who: Browser, code: string, extra: Record<string, unknown> = {}): Promise<void> {
    const proof = await this.sign(who, session.memberJoinMessage(this.transcript, who.memberKey, BOX_KEY));
    const seen = this.records.length;
    await this.send({
      t: 'join',
      protocol: session.SESSION_PROTOCOL_ID,
      code,
      clientName: CLIENT_NAME,
      memberKey: who.memberKey,
      boxKey: BOX_KEY,
      proof,
      ...extra,
    });
    await this.pump(() => this.records.length > seen);
  }

  async joinOptions(who: Browser, code: string, origin = APP_ORIGIN, signer: Browser = who): Promise<void> {
    const proof = await this.sign(signer, session.memberJoinOptionsMessage(this.transcript, who.memberKey, origin));
    const seen = this.records.length;
    await this.send({
      t: 'join-options',
      protocol: session.SESSION_PROTOCOL_ID,
      code,
      memberKey: who.memberKey,
      origin,
      proof,
    });
    await this.pump(() => this.records.length > seen);
  }

  async member(who: Browser, keyId: string, signer: Browser = who): Promise<void> {
    const proof = await this.sign(signer, session.memberAuthMessage(this.transcript, keyId, who.appSession));
    const seen = this.records.length;
    await this.send({ t: 'member', protocol: session.SESSION_PROTOCOL_ID, keyId, appSession: who.appSession, proof });
    await this.pump(() => this.records.length > seen);
  }

  #nextId = 1;
  /** One request on a serving session and its answer. */
  async ask(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; headers: Record<string, string>; body: Record<string, unknown> & { code?: string } }> {
    const id = this.#nextId++;
    await this.send({
      t: 'req',
      id,
      method,
      path,
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const answered = (): boolean => this.records.some(entry => entry.message.t === 'res' && entry.message.id === id);
    await this.pump(answered);
    const answer = this.records.find(entry => entry.message.t === 'res' && entry.message.id === id)?.message;
    if (answer === undefined)
      throw new Error(`no answer to ${method} ${path}${this.end === undefined ? '' : ` (ended ${this.end.code})`}`);
    const res = answer as { status: number; headers?: Record<string, string>; body: string };
    const parsed = res.body === '' ? {} : (JSON.parse(res.body) as Record<string, unknown>);
    const error = parsed.error;
    const code =
      typeof parsed.code === 'string'
        ? parsed.code
        : typeof error === 'object' && error !== null
          ? (error as { code?: string }).code
          : undefined;
    return {
      status: res.status,
      headers: res.headers ?? {},
      body: { ...parsed, ...(code === undefined ? {} : { code }) },
    };
  }

  /**
   * Pull everything the daemon has queued for this end. With no `until` it stops once the daemon has been quiet for a
   * few rounds (what a test uses to prove nothing more comes). With one it waits for that very thing the daemon is
   * bound to send, however long the daemon's own async crypto takes under load, and gives up only after
   * {@link WAIT_ROUNDS} quiet rounds (a count of rounds, not a clock), so a daemon that never answers still fails.
   */
  async pump(until?: () => boolean): Promise<void> {
    let patience = until === undefined ? QUIET_ROUNDS : WAIT_ROUNDS;
    let idle = 0;
    while (idle < patience && this.end === undefined) {
      await settle(4);
      let pulled = false;
      for (let next = this.link.outbound.next(); next !== undefined; next = this.link.outbound.next()) {
        if (isSessionEnd(next)) {
          this.carrierEnd = next;
          this.end ??= next;
          return;
        }
        pulled = true;
        await this.#receive(next.bytes);
      }
      // A terminal seal may be queued behind the answer: drain it before returning the latched outcome.
      if (until?.() === true) patience = QUIET_ROUNDS;
      if (pulled) idle = 0;
      else {
        idle += 1;
        await new Promise(resolve => setTimeout(resolve, 2));
      }
    }
  }

  #window = session.newReceiveWindow();

  /** The browser returns credit once half a window is owed, as the app's channel does (R96). */
  #credit(): void {
    if (this.end !== undefined) return;
    const owed = session.creditToReturn(this.#window);
    if (owed === 0) return;
    this.#window = session.recordCredited(this.#window, owed);
    this.link.inbound(
      session.encodeFrame({
        kind: session.FRAME_KINDS.credit,
        sessionId: this.#sessionId,
        sequence: 0,
        payload: session.encodeCreditPayload(owed),
      }),
    );
  }

  async #receive(bytes: Uint8Array): Promise<void> {
    this.wire.push(Uint8Array.from(bytes));
    const decoded = session.decodeFrame(bytes);
    if (!decoded.ok) throw new Error(decoded.reason);
    const frame = decoded.frame;
    if (frame.kind === session.FRAME_KINDS.handshake) {
      this.#hello = frame;
      return;
    }
    if (frame.kind !== session.FRAME_KINDS.data) return;
    const channel = this.#channel;
    if (channel === undefined) throw new Error('record before keys');
    const opened = await session.openRecord(kernelCrypto, channel, frame);
    if (!opened.ok) throw new Error(opened.reason);
    this.#channel = opened.state;
    this.#window = session.recordConsumed(this.#window);
    this.#credit();
    const text = session.utf8Text(opened.plaintext) ?? '';
    const message = JSON.parse(text) as Record<string, unknown>;
    if (
      message.t === 'session-end' &&
      message.protocol === session.SESSION_PROTOCOL_ID &&
      typeof message.code === 'number' &&
      typeof message.reason === 'string'
    ) {
      this.end = { code: message.code, reason: message.reason };
    } else this.records.push({ message, bytes: opened.plaintext.length, text });
  }

  last(t: string): Received | undefined {
    return [...this.records].reverse().find(record => record.message.t === t);
  }
}

/** Joins with a fresh session and answers the `joined` response (or throws). */
export async function joinWith(
  fx: RegistryFixture,
  who: Browser,
  code: string,
  carrier = 'relay',
): Promise<
  { keyId: string; memberId: string; registryCount: number; passkeyWindowEndsAt: string } & Record<string, unknown>
> {
  const end = await fx.open(carrier).handshake();
  await end.join(who, code);
  const outcome = end.records[0]?.message;
  if (outcome?.t !== 'joined')
    throw new Error(
      `join: ${JSON.stringify(outcome)} end=${JSON.stringify(end.end)} records=${end.records.length} logs=${JSON.stringify(fx.host.logs)} report=${JSON.stringify(fx.layer.report())}`,
    );
  return outcome.response as never;
}

/** A serving member session for a joined key. */
export async function memberSession(
  fx: RegistryFixture,
  who: Browser,
  keyId: string,
  carrier = 'relay',
): Promise<BrowserEnd> {
  const end = await fx.open(carrier).handshake();
  await end.member(who, keyId);
  return end;
}

const b64 = (value: Uint8Array | string): string => Buffer.from(value).toString('base64url');

/** Registers the key's one passkey in its window and unlocks, as the app does. */
export async function unlock(end: BrowserEnd): Promise<void> {
  const credentialId = b64(CREDENTIAL);
  const options = await end.ask('POST', '/v1/shared/passkeys/options', { origin: APP_ORIGIN });
  if (options.status !== 200) throw new Error(`passkey options ${options.status} ${JSON.stringify(options.body)}`);
  const registered = await end.ask('POST', '/v1/shared/passkeys', {
    credentialId,
    clientDataJSON: b64('client'),
    attestationObject: b64('attestation'),
  });
  if (registered.status !== 201) throw new Error(`passkey ${registered.status} ${JSON.stringify(registered.body)}`);
  await unlockOnly(end);
}

export async function unlockOnly(end: BrowserEnd): Promise<{ status: number; body: Record<string, unknown> }> {
  const opened = await end.ask('POST', '/v1/shared/unlock/options', { origin: APP_ORIGIN });
  if (opened.status !== 200) return opened;
  return await end.ask('POST', '/v1/shared/unlock', {
    credentialId: b64(CREDENTIAL),
    clientDataJSON: b64('client'),
    authenticatorData: b64('authenticator'),
    signature: b64('signature'),
  });
}

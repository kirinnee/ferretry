/** Type-level tests for the Process bus contract (CORE-30a): compiled by `tsc --noEmit`, never run. */
import type { PluginId } from '../../contract/ids.ts';
import type { RootName } from '../../contract/ports/roots.ts';
import {
  BUS_ERROR_SENTENCES,
  BUS_LIMITS,
  BUS_PROTOCOL,
  type BuildHash,
  type BusApi,
  type BusError,
  type BusFrame,
  type BusEmitter,
  type BusHandlers,
  type BusMethodSpec,
  type BusFence,
  type BusPeer,
  type BusRequestId,
  type BusTransport,
  type CancelFrame,
  type EventFrame,
  type HelloFrame,
  HELLO_REFUSALS,
  type HostApi,
  type HostMethodName,
  type HostPrincipal,
  type HostRequestFrame,
  type HostToProcessFrame,
  type KindHeartbeat,
  type BusKindHeartbeat,
  BUS_HEARTBEAT_RANGE,
  type StateMutateResult,
  type SecretUseResult,
  HOST_METHODS,
  type LedgerReceipt,
  type ProcessEpoch,
  type ProcessGrants,
  type ProcessIdentity,
  type ProcessInstance,
  type ProcessKind,
  type ProcessToHostFrame,
  type Unsendable,
  type RequestFrame,
  type ResponseFrame,
  type StreamId,
  type StreamVersion,
  type WelcomeFrame,
} from '../../contract/bus/index.ts';
import type { SyncVersion } from '../../host/session/wire/sync-frames.ts';

declare const id: BusRequestId;
declare const stream: StreamId;
declare const receipt: LedgerReceipt;
declare const build: BuildHash;
const caller = 'board' as PluginId;

export const identity: ProcessIdentity = {
  kind: 'tails' as ProcessKind,
  owner: 'ferrets' as PluginId,
  instance: 'main' as ProcessInstance,
  epoch: 7 as ProcessEpoch,
};

// ---- the handshake: one version ----
export const hello: HelloFrame = { t: 'hello', protocol: BUS_PROTOCOL, build, identity };
// @ts-expect-error one version: a hello for any other protocol number does not type
export const helloV2: HelloFrame = { t: 'hello', protocol: 2, build, identity };
// @ts-expect-error the build is a hash the host checks, not any string
export const helloAnyBuild: HelloFrame = { t: 'hello', protocol: BUS_PROTOCOL, build: 'abc', identity };
// @ts-expect-error the identity names its epoch: there is no process without one
export const noEpoch: ProcessIdentity = { kind: identity.kind, owner: identity.owner, instance: identity.instance };
export const refusalSentence: string = HELLO_REFUSALS['build-mismatch'];

const grants: ProcessGrants = {
  roots: [{ name: 'transcripts' as RootName, path: '/x', access: 'read' }],
  masks: true,
  state: [{ name: 'tail-log', path: '/s/tail-log.sqlite' }],
};
export const welcome: WelcomeFrame = {
  t: 'welcome',
  protocol: BUS_PROTOCOL,
  grants,
  limits: BUS_LIMITS,
  hostMethods: ['fetch', 'state.mutate'],
  budget: { crashes: 0, of: 3, windowMs: 600_000 },
};
// @ts-expect-error a root is granted READ ONLY
export const writeRoot: ProcessGrants = { ...grants, roots: [{ name: 'x' as RootName, path: '/x', access: 'write' }] };
// @ts-expect-error nothing is ambient: a grant names masks and state too, there is no default
export const partialGrants: ProcessGrants = { roots: [] };

// ---- directions ----
hello satisfies ProcessToHostFrame;
// @ts-expect-error only the host welcomes
welcome satisfies ProcessToHostFrame;
// @ts-expect-error only the process says hello
hello satisfies HostToProcessFrame;
// @ts-expect-error only the process beats
export const beatFromHost: HostToProcessFrame = { t: 'beat', n: 1 };
export const drain: HostToProcessFrame = { t: 'drain', deadlineMs: BUS_LIMITS.drainMs };

// ---- request ids: required where an answer is owed ----
export const request: RequestFrame = { t: 'req', id, caller, method: 'read', body: { at: 1 }, deadlineMs: 2_000 };
// @ts-expect-error a request without an id does not type
export const requestNoId: RequestFrame = { t: 'req', caller, method: 'read', body: null, deadlineMs: 2_000 };
// @ts-expect-error nor does one with a bare string id (the caller mints a BusRequestId and keeps it)
export const requestStringId: RequestFrame = { ...request, id: 'r1' };
// @ts-expect-error an answer names the request it answers
export const responseNoId: ResponseFrame = { t: 'res', caller, result: { ok: true, value: 1 }, replayed: false };
// @ts-expect-error a cancel names the request it cancels
export const cancelNoId: CancelFrame = { t: 'cancel', caller };
// @ts-expect-error an event is one-way: it carries no id and gets no answer
export const eventWithId: EventFrame = { t: 'evt', id, topic: 'mask-changed', body: null };
// @ts-expect-error a frame the bus does not define
export const unknownFrame: BusFrame = { t: 'ping' };
export const bytes: RequestFrame = { ...request, body: new Uint8Array([1, 2]) };

// ---- errors are values with sentences ----
export const busy: BusError = { code: 'busy', sentence: BUS_ERROR_SENTENCES.busy };
export const refused: BusError = { code: 'refused', reason: 'stale', sentence: 'The row moved on.' };
// @ts-expect-error a handler's refusal names its own word
export const refusedNoReason: BusError = { code: 'refused', sentence: BUS_ERROR_SENTENCES.refused };
// @ts-expect-error every error carries its sentence
export const noSentence: BusError = { code: 'timeout' };
// @ts-expect-error only the codes the bus defines
export const madeUp: BusError = { code: 'oops', sentence: 'x' };

// ---- streams: (epoch, seq), the Device Sync shape ----
export const version: StreamVersion = { epoch: 2, seq: 10 };
declare const syncVersion: SyncVersion;
version satisfies SyncVersion;
syncVersion satisfies StreamVersion;
export const reset: BusFrame = { t: 'stream-reset', stream, version, page: { rows: [] }, more: false };
export const resume: BusFrame = { t: 'stream-open', stream, caller, topic: 'tail', from: version, window: 64 };
// @ts-expect-error a resume names a version or `none`, never a bare sequence
export const bareSeq: BusFrame = { t: 'stream-open', stream, caller, topic: 'tail', from: 10, window: 64 };
// @ts-expect-error a reset says whether older state exists
export const resetNoMore: BusFrame = { t: 'stream-reset', stream, version, page: null };
// @ts-expect-error an item carries its version
export const itemNoVersion: BusFrame = { t: 'stream-item', stream, body: 'x' };

// ---- APIs, handlers and peers ----
interface TailApi extends BusApi {
  readonly methods: {
    readonly page: {
      readonly request: { readonly from: number };
      readonly response: string[];
      readonly effect: 'none';
    };
    readonly mark: {
      readonly request: { readonly seq: number };
      readonly response: number;
      readonly effect: 'ledgered';
    };
  };
  readonly events: { readonly 'tail-moved': { readonly ferret: string } };
  readonly streams: { readonly tail: { readonly item: string; readonly page: string[] } };
}

// @ts-expect-error there is no in-memory effect: a change is ledgered or it is not exactly once
export const memoryEffect: BusMethodSpec = { request: null, response: null, effect: 'memory' };

export const handlers: BusHandlers<TailApi> = {
  page: async () => ({ ok: true, value: ['a'] }),
  mark: async () => ({ ok: true, value: { value: 3, receipt } }),
};
export const forgotLedger: BusHandlers<TailApi> = {
  page: async () => ({ ok: true, value: ['a'] }),
  // @ts-expect-error a ledgered method answers only with the store's receipt
  mark: async () => ({ ok: true, value: 3 }),
};
// @ts-expect-error every method has its handler
export const missingHandler: BusHandlers<TailApi> = { page: async () => ({ ok: true, value: [] }) };

declare const peer: BusPeer<TailApi>;
export const called = peer.call(id, 'page', { from: 1 });
// @ts-expect-error there is no call without a request id
export const callNoId = peer.call('page', { from: 1 });
// @ts-expect-error the body is the method's
export const wrongBody = peer.call(id, 'mark', { from: 1 });
// @ts-expect-error only declared methods
export const notAMethod = peer.call(id, 'delete', null);
export const following = peer.open('tail', 'none', event => {
  if (event.kind === 'item') event.body satisfies string;
  if (event.kind === 'reset') event.page satisfies string[];
});

// ---- the transport is a port: frames out, unknown in ----
declare const host: BusTransport<HostToProcessFrame>;
export const sent: 'sent' | 'full' | 'closed' = host.send(welcome);
// @ts-expect-error the host's end cannot send a process's frame
export const wrongWay = host.send(hello);
export const inbound = host.onFrame(frame => {
  // @ts-expect-error nothing arrives typed: the engine parses it first
  frame.t;
});

// ---- ids are per caller ----
// @ts-expect-error a request names its caller: ids, answers and caps are kept per caller
export const requestNoCaller: RequestFrame = { t: 'req', id, method: 'read', body: null, deadlineMs: 2_000 };
// @ts-expect-error an answer names the caller with the id
export const responseNoCaller: ResponseFrame = { t: 'res', id, result: { ok: true, value: 1 }, replayed: false };
export const perCaller: number = BUS_LIMITS.maxInFlightPerCaller + BUS_LIMITS.maxStreamsPerCaller;

// ---- fences: an act on a running thing names the launch it is meant for ----
interface ControlApi extends BusApi {
  readonly methods: {
    readonly input: {
      readonly request: { readonly text: string };
      readonly response: null;
      readonly effect: 'ledgered';
      readonly fenced: true;
    };
    readonly look: { readonly request: null; readonly response: string; readonly effect: 'none' };
  };
  readonly events: Record<never, never>;
  readonly streams: Record<never, never>;
}
declare const control: BusPeer<ControlApi>;
const fence: BusFence = { target: 'ferret-1', generation: 4 };
export const fenced = control.call(id, 'input', { text: 'y' }, { fence });
// @ts-expect-error a fenced act cannot be called without its fence
export const unfencedCall = control.call(id, 'input', { text: 'y' });
// @ts-expect-error nor with options that leave it out
export const unfencedOptions = control.call(id, 'input', { text: 'y' }, { deadlineMs: 500 });
export const unfencedRead = control.call(id, 'look', null);
export const fencedFrame: RequestFrame = { ...request, method: 'input', fence };
export const staleFence: BusError = { code: 'stale-fence', sentence: BUS_ERROR_SENTENCES['stale-fence'] };

// ---- no frame carries a secret value or a device key ----
type SecretValue = Unsendable<string>;
type DevicePrivateKey = Unsendable<Uint8Array>;
interface LeakyAnswerApi extends BusApi {
  readonly methods: {
    readonly reveal: {
      readonly request: null;
      readonly response: { readonly value: SecretValue };
      readonly effect: 'none';
    };
  };
  readonly events: Record<never, never>;
  readonly streams: Record<never, never>;
}
interface LeakyEventApi extends BusApi {
  readonly methods: Record<never, never>;
  readonly events: { readonly paired: DevicePrivateKey };
  readonly streams: Record<never, never>;
}
interface LeakyStreamApi extends BusApi {
  readonly methods: Record<never, never>;
  readonly events: Record<never, never>;
  readonly streams: {
    readonly env: { readonly item: { readonly a: { readonly b: SecretValue } }; readonly page: null };
  };
}
// @ts-expect-error no peer for an API whose answer could hold a secret value
export type NoLeakyPeer = BusPeer<LeakyAnswerApi>;
// @ts-expect-error no handlers either
export type NoLeakyHandlers = BusHandlers<LeakyAnswerApi>;
// @ts-expect-error nor an emitter of an event that carries a device key
export type NoLeakyEmitter = BusEmitter<LeakyEventApi>;
// @ts-expect-error nor a stream whose items hold one, however deep
export type NoLeakyStream = BusPeer<LeakyStreamApi>;
// @ts-expect-error a mask arrives as a grant flag (Vault's matcher, never a value); a welcome has no field for a secret
export const secretInGrants: ProcessGrants = { ...grants, secrets: { TOKEN: 'x' } };

// ---- code plugins, gap 1: ledgered writes from a process go through the host's `state.mutate` ----
declare const hostPeer: BusPeer<HostApi>;
export const mutated = hostPeer.call(id, 'state.mutate', { ops: [{ state: 'tail-log', change: { seq: 3 } }] });
// @ts-expect-error a mutation names its ops: there is no state.mutate without them
export const mutateNoOps = hostPeer.call(id, 'state.mutate', {});
// @ts-expect-error a process holds no receipt minting of its own: only the owner's store makes a LedgerReceipt
export const forgedReceipt: LedgerReceipt = {};
export const mutateHandler: BusHandlers<HostApi>['state.mutate'] = async () => ({
  ok: true,
  value: { value: { applied: 1 } satisfies StateMutateResult, receipt },
});
export const mutateForgotLedger: BusHandlers<HostApi>['state.mutate'] =
  // @ts-expect-error the host's state.mutate answers only with the owner's store's receipt (CORE-6d), never a bare value
  async () => ({ ok: true, value: { applied: 1 } });

// ---- code plugins, gap 2: host methods are named, checked per call against the manifest ----
export const hostMethodNames: readonly HostMethodName[] = HOST_METHODS;
// @ts-expect-error only the host methods the contract names (a made-up one is not callable)
export const notAHostMethod: HostMethodName = 'fs.write';
// @ts-expect-error the host API offers exactly the named methods: a call to another does not type
export const notAHostCall = hostPeer.call(id, 'fs.write', null);
// @ts-expect-error a welcome lists the host methods THIS process may call: there is no default of "all"
export const welcomeNoHostMethods: WelcomeFrame = {
  t: 'welcome',
  protocol: BUS_PROTOCOL,
  grants,
  limits: BUS_LIMITS,
  budget: { crashes: 0, of: 3, windowMs: 600_000 },
};
// @ts-expect-error and it lists only named host methods
export const welcomeMadeUp: WelcomeFrame = { ...welcome, hostMethods: ['fs.write'] };
// a call outside the list is a refusal VALUE at call time (typed error), never a throw
export const notAllowedHere: BusError = { code: 'not-granted', sentence: BUS_ERROR_SENTENCES['not-granted'] };
// @ts-expect-error a secret is used by name and its value never crosses: the answer has no field for it
export const secretValue: SecretUseResult = { exitCode: 0, output: '', value: 'hunter2' };

// ---- code plugins, gap 3: the host stamps a principal on every host → process request ----
export const principal: HostPrincipal = { kind: 'device', deviceId: 'phone-1' };
const hostRequest: HostRequestFrame = { ...request, principal };
export const hostRequestOnWire: HostToProcessFrame = { ...hostRequest };
// @ts-expect-error a host → process request without a principal does not type: the host stamps one on every request
export const hostRequestNoPrincipal: HostToProcessFrame = { ...request };
// @ts-expect-error a process cannot forge a principal: its requests to the host carry none
export const forgedPrincipal: ProcessToHostFrame = { ...request, principal: { kind: 'owner' } };
// @ts-expect-error the principal is a closed set of kinds
export const madeUpPrincipal: HostPrincipal = { kind: 'root' };
// @ts-expect-error ids only: no key, no token, no secret rides on a principal
export const principalWithKey: HostPrincipal = { kind: 'device', deviceId: 'phone-1', privateKey: 'x' };
interface PrincipalApi extends BusApi {
  readonly methods: Record<never, never>;
  readonly events: { readonly asked: HostPrincipal };
  readonly streams: Record<never, never>;
}
// Unsendable-safe: an API that carries a principal still types (it holds no secret)
export type PrincipalPeer = BusPeer<PrincipalApi>;

// ---- code plugins, gap 4: two live processes of one kind and owner, told apart by instance ----
export const blue: ProcessIdentity = { ...identity, instance: 'blue' as ProcessInstance, epoch: 3 as ProcessEpoch };
export const green: ProcessIdentity = { ...identity, instance: 'green' as ProcessInstance, epoch: 1 as ProcessEpoch };

// ---- code plugins, gap 5: the beat is per kind and rides in welcome's limits ----
declare const beats: BusKindHeartbeat;
export const pluginBeat: KindHeartbeat = beats.heartbeatFor('plugin-host' as ProcessKind);
export const looserWelcome: WelcomeFrame = {
  ...welcome,
  limits: { ...BUS_LIMITS, heartbeatMs: pluginBeat.heartbeatMs, missedBeats: pluginBeat.missedBeats },
};
export const beatRange: number = BUS_HEARTBEAT_RANGE.heartbeatMs.max + BUS_HEARTBEAT_RANGE.missedBeats.max;
// @ts-expect-error a kind loosens its beat only: it cannot change a frame size or any other limit
export const kindSetsFrameSize: KindHeartbeat = { heartbeatMs: 5_000, missedBeats: 6, maxFrameBytes: 1 };

// ---- FT-0: a linked Tail host is a principal kind of its own; ids only, and nothing about it widens a grant ----
export const hostPrincipal: HostPrincipal = { kind: 'host', hostId: 'tails-1' };
// @ts-expect-error a host principal is ids only: no key rides on it
export const hostPrincipalWithKey: HostPrincipal = { kind: 'host', hostId: 'tails-1', hostKey: 'x' };
// @ts-expect-error FT-5: a `host` principal must name its host
export const hostPrincipalNoId: HostPrincipal = { kind: 'host' };
// @ts-expect-error FT-5: an owner is no host: it carries no host id
export const ownerWithHostId: HostPrincipal = { kind: 'owner', hostId: 'tails-1' };
// @ts-expect-error FT-5: a device principal must name its device
export const deviceNoId: HostPrincipal = { kind: 'device' };

import type {
  ApiRequest,
  Arrival,
  CarrierKey,
  FerretId,
  HolderId,
  LocalArrival,
  RouteDescriptor,
  ScopedRoute,
  SessionId,
  SessionPrincipal,
} from '@ferretry/kernel/contract';
import { resolve } from 'node:path';
import { addDuration, epochMs, type Instant, instantFromEpochMs, minutes } from '@ferretry/std';
import {
  type AuditDraft,
  type CapabilityGrants,
  cap,
  DEFAULT_GATE_CONFIG,
  FULL_DEVICE_GRANTS,
  NO_DEVICE_GRANTS,
  type GateConfig,
  type WardenRemedyAuthorizer,
} from '../../../contract/index.ts';
import {
  FakeDeviceProvider,
  FakeFerretBearers,
  FakeStepUpWitness,
  holder,
  T0,
} from '../../../contract/testing/index.ts';
import { GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { bearerDigest } from '../../../daemon/lib/api/authentication.ts';
import { CredentialWatch } from '../../../daemon/lib/api/credential-watch.ts';
import { FailClosedStepUps } from '../../../daemon/lib/step-up/witness.ts';
import type { KeysUnread } from '../../../daemon/lib/tokens/host-keys.ts';
import { loadManifests, loadWorkspace } from '../../../../../../scripts/gen/lib/workspace.ts';

const REPO_ROOT = resolve(import.meta.dir, '../../../../../..');

/** Fixed, fake tokens: never a real credential. */
export const ADMIN = 'admin-token-for-tests-0000000000000000000000';
export const WARDEN = 'warden-token-for-tests-000000000000000000000';
export const FERRET_TOKEN = `fys_${'a'.repeat(43)}`;
export const FERRET = 'F12' as FerretId;

/** Only the kernel's listener makes a local arrival; tests stand in for it. */
export const local = (privileged = false): Arrival => ({ kind: 'local', privileged }) as LocalArrival;
export const carried = (carrier = 'relay'): Arrival => ({ kind: 'carried', carrier: carrier as CarrierKey });

export interface RequestOptions {
  readonly method?: string;
  readonly path?: string;
  readonly arrival?: Arrival;
  readonly bearer?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly device?: string;
  readonly member?: string;
  /**
   * The page-lifetime id the kernel stamps beside the transcript-keyed `session`. Absent, the principal carries none
   * (the old fixture shape, where `session` alone named the page); set, the two differ, as in a real session.
   */
  readonly appSession?: string;
  readonly clientAddress?: string;
  /**
   * The carrying session's end, shared by EVERY request of that session (the kernel's `CarriedRequests`). The request's
   * own `signal` is that session signal joined with its own settle, as in production: ending the request
   * (`settle()`) does not end the session, and the session staying open does not keep the request alive.
   */
  readonly session?: AbortSignal;
}

/** A call; reading its body throws, so a test proves a refusal came before the body was read. */
export function request(options: RequestOptions = {}): ApiRequest & { bodyRead: () => boolean; settle: () => void } {
  let read = false;
  const own = new AbortController();
  const headers = new Map<string, string>(Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (options.bearer !== undefined) headers.set('authorization', `Bearer ${options.bearer}`);
  const who = options.device ?? options.member;
  const principal: SessionPrincipal | undefined =
    who === undefined
      ? undefined
      : {
          kind: options.device === undefined ? 'member' : 'device',
          holder: who as HolderId,
          session: `s-${who}` as SessionId,
          leaseUntil: addDuration(T0, minutes(15)),
          ...(options.appSession === undefined ? {} : { appSession: options.appSession }),
        };
  return {
    method: options.method ?? 'GET',
    path: options.path ?? '/v1/test',
    query: new Map(),
    headers,
    arrival: options.arrival ?? (principal === undefined ? local() : carried()),
    ...(principal === undefined ? {} : { principal }),
    ...(options.clientAddress === undefined ? {} : { clientAddress: options.clientAddress }),
    signal: options.session === undefined ? own.signal : AbortSignal.any([options.session, own.signal]),
    text: async () => {
      read = true;
      throw new Error('a refusal must come before the body is read');
    },
    bodyRead: () => read,
    settle: () => own.abort(),
  };
}

/** A descriptor with today's defaults: operator, any caller, nothing else. */
export function descriptor(fields: Partial<RouteDescriptor> = {}): ScopedRoute {
  return {
    method: 'GET',
    path: '/v1/test',
    minimum: 'operator',
    caller: 'any',
    audit: { skip: 'test' },
    guard: { none: 'test' },
    ...fields,
  };
}

export const terminalUse = descriptor({ capability: cap('terminal', 'use') });
export const fleetUse = descriptor({ capability: cap('fleet', 'use') });
export const fleetConfigure = descriptor({ capability: cap('fleet', 'configure') });

export interface World {
  readonly gate: GateAdmission;
  readonly devices: FakeDeviceProvider;
  readonly members: FakeDeviceProvider;
  readonly ferrets: FakeFerretBearers;
  /** Access's `step-up:device` value, as a fake with today's answers. */
  readonly stepUps: FakeStepUpWitness;
  readonly audits: AuditDraft[];
  readonly recorded: AuditDraft[];
  policy: GateConfig | undefined;
  /** The warden-remedy authorizer the daemon was built with; absent until a test wires one. */
  remedies: WardenRemedyAuthorizer | undefined;
  now: Instant;
  /** The host's own keys are not read (yet): then no token is known either. */
  keysUnread: KeysUnread | undefined;
  devicesOff: boolean;
  /** No `step-up:device` provider (Access off), or one that throws. */
  stepUpsOff: boolean | 'throwing';
  /** Devices whose own unlock setting is OFF (a phone, owner ruling 2026-12-17); every other device is asked. */
  readonly unlockOff: Set<string>;
  /** Enrols a device, unlocked for an hour unless told otherwise. */
  enrol(id: string, grants?: CapabilityGrants, unlocked?: boolean): void;
  /** Registers a worker machine: no grants, never unlocked (it holds no passkey), `platform: 'worker'`. */
  enrolWorker(id: string): void;
}

export function world(
  initial: Partial<Pick<World, 'policy'>> & { readonly skipsPasskey?: boolean; readonly auditFails?: boolean } = {},
): World {
  const devices = new FakeDeviceProvider();
  const members = new FakeDeviceProvider();
  const ferrets = new FakeFerretBearers();
  ferrets.issue(bearerDigest(FERRET_TOKEN), FERRET);
  const audits: AuditDraft[] = [];
  const recorded: AuditDraft[] = [];
  const state: World = {
    devices,
    members,
    ferrets,
    audits,
    recorded,
    policy: 'policy' in initial ? initial.policy : DEFAULT_GATE_CONFIG,
    remedies: undefined,
    now: T0,
    keysUnread: undefined,
    devicesOff: false,
    stepUpsOff: false,
    stepUps: undefined as never,
    unlockOff: new Set<string>(),
    gate: undefined as never,
    enrol(id, grants = FULL_DEVICE_GRANTS, unlocked = true) {
      devices.enrol(holder(id), grants, unlocked ? addDuration(state.now, minutes(60)) : undefined);
    },
    enrolWorker(id) {
      devices.enrol(holder(id), NO_DEVICE_GRANTS, undefined, 'worker');
    },
  };
  const stepUps = new FakeStepUpWitness({
    nowMs: () => epochMs(state.now),
    settings: () => state.policy?.security,
    unlockOn: deviceId => !state.unlockOff.has(deviceId),
    unlockedUntil: deviceId => {
      const standing = devices.standing(holder(deviceId));
      return typeof standing === 'object' && standing.unlockedUntil !== undefined
        ? epochMs(standing.unlockedUntil)
        : undefined;
    },
  });
  // Followed as the built daemon follows them (G149): a provider's own notice re-asks the open streams.
  const credentialWatch = new CredentialWatch(() => gate.policyChanged());
  const gate = new GateAdmission({
    tokens: () => (state.keysUnread === undefined ? { admin: ADMIN, warden: WARDEN } : undefined),
    keysUnread: () => state.keysUnread,
    ferrets: () => ferrets,
    devices: () => credentialWatch.follow('device', state.devicesOff ? undefined : devices),
    members: () => credentialWatch.follow('member', members as never),
    policy: () => state.policy,
    remedies: () => state.remedies,
    stepUps: new FailClosedStepUps(() => {
      if (state.stepUpsOff === 'throwing') throw new Error('the step-up provider failed');
      return state.stepUpsOff ? undefined : stepUps;
    }, initial.skipsPasskey === true),
    now: () => state.now,
    refused: draft => audits.push(draft),
    recordedOnce: async draft => {
      recorded.push(draft);
    },
    recorded: draft => {
      if (initial.auditFails === true) throw new Error('the audit log could not be written');
      recorded.push(draft);
    },
    clientName: 'fy',
  });
  Object.assign(state, { gate, stepUps });
  return state;
}

/** The status and code a decision answers with, or `admitted`. */
function outcome(decision: ReturnType<GateAdmission['admit']>): string {
  if (decision.outcome === 'admitted') return 'admitted';
  const body = JSON.parse(String(decision.response.body)) as { code?: string };
  return `${decision.response.status} ${body.code ?? ''}`.trim();
}

export function admit(w: World, route: ScopedRoute, options: RequestOptions = {}) {
  const call = request({ method: route.method, path: route.path, ...options });
  const decision = w.gate.admit({ table: 'route', descriptor: route, request: call, params: new Map() });
  return { decision, outcome: outcome(decision), call };
}

export const later = (instant: Instant, ms: number): Instant => instantFromEpochMs(epochMs(instant) + ms);

// ─── the routes the shipped manifests declare ─────────────────────────────────────────────────────────────────────

/** Every route, socket and member route a shipped manifest declares, by `METHOD path`, as admission is asked it. */
export async function declaredRoutes(): Promise<ReadonlyMap<string, ScopedRoute>> {
  const { loaded, failures } = await loadManifests(loadWorkspace(REPO_ROOT));
  if (failures.length > 0) throw new Error(`a manifest failed to load: ${failures.join('; ')}`);
  const routes = new Map<string, ScopedRoute>();
  for (const { manifest } of loaded)
    for (const declared of [...(manifest.actions?.routes ?? []), ...(manifest.actions?.sockets ?? [])])
      routes.set(`${declared.method} ${declared.path}`, declared as unknown as ScopedRoute);
  return routes;
}

/** One declared route, or a failure naming it: a row test pinned to a route that moved must say so. */
export async function declaredRoute(key: string): Promise<ScopedRoute> {
  const found = (await declaredRoutes()).get(key);
  if (found === undefined) throw new Error(`no manifest declares ${key}`);
  return found;
}

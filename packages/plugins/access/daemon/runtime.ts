/**
 * Access's composition (today's `createPairing` in `daemon/bin/fyd.ts`, the part that is Access's): the pairing,
 * device-grant, passkey/step-up and push services, wired to the kernel ports, Gate and Connections, and the four
 * values Access provides to the kernel and Gate — the `device` and `pair` session modes, the `credentials:device`
 * provider and the `step-up:device` witness.
 *
 * Built synchronously (`build` may not await); the services open their state on first use through `ready()`, the way
 * today's daemon opened them before serving. Until they are open, a session mode refuses and the credential provider
 * answers `unknown` — both fail closed.
 */
import {
  type CredentialProvider,
  DEFAULT_SECURITY_SETTINGS,
  type DeviceHolderStanding,
  type GateApi,
  type HostEnroller,
  type SecuritySettings,
  type StepUpWitness,
} from '@ferretry/core-gate/contract';
import {
  errorResponse,
  type HolderId,
  type KernelPorts,
  type ModeHolder,
  type ModeRedeemed,
  type ModeRedemption,
  type RouteHandler,
  type SessionMode,
} from '@ferretry/kernel/contract';
import type { ConnectionsApi } from '@ferretry/plugin-connections/contract';
import { epochMs, instantFromEpochMs, milliseconds } from '@ferretry/std';
import { LiveWindowLedger, type LiveWindowView } from '@ferretry/std/live-window';
import { z } from 'zod';
import {
  type AccessApi,
  type ConnectionAdvertisement,
  type Buzz,
  BuzzSchema,
  PUSH_URGENT_TTL_SECONDS,
  DevicesChanged,
  PairedDeviceIdSchema,
  PairingDeviceNameSchema,
  type PasskeyVerifier,
  type StagedStepUp,
  type StagedStepUpAct,
} from '../contract/index.ts';
import { JournalGrantAudit } from './adapters/grants/runtime-grant-ports.ts';
import { NodePairingCryptography } from './adapters/pairing/node-pairing-cryptography.ts';
import { StatePairingRepository } from './adapters/pairing/state-pairing-repository.ts';
import { StateHeldDevices } from './adapters/pairing/state-held-devices.ts';
import { WebCryptoPasskeyCrypto } from './adapters/passkeys/webcrypto-passkey-crypto.ts';
import { StatePushRepository } from './adapters/push/state-push-repository.ts';
import { WebPushFetchTransport } from './adapters/push/web-push-transport.ts';
import { StateVapidKeys } from './adapters/push/webcrypto-vapid-keys.ts';
import { StatePasskeyStore } from './adapters/step-up/state-passkey-store.ts';
import { StateUnlockLedger } from './adapters/step-up/state-unlock-ledger.ts';
import {
  type CapabilityGuard,
  DeviceGrantService,
  DeviceUnlockService,
  decideCapability,
  describeGrantRefusal,
  type GrantEvaluation,
  isGovernedCaller,
} from './lib/grants/index.ts';
import {
  AuditedPairingService,
  LiveDeviceConnections,
  PairingDeviceRegistry,
  type PairingService,
  PushNewDeviceAlert,
} from './lib/pairing/index.ts';
import {
  DeviceKeySchema,
  deviceRotateMessage,
  type Ed25519Verifier,
  verifyDeviceProof,
} from './lib/proof/device-proof.ts';
import { buzzPayload, clearPayload, HighPushCap, PairedPushDevices, PushService } from './lib/push/index.ts';
import type { PushHealth } from './lib/push/health.ts';
import { stateRedirectWriter } from './adapters/pairing/redirect-writer.ts';
import { PairAsks, type PairAskDeps } from './lib/pair-asks/service.ts';
import { pairingRoutes } from './lib/routes/pairing.ts';
import { pairingRedirectRoutes } from './lib/routes/pairing-redirect.ts';
import { pushRoutes } from './lib/routes/push.ts';
import { workerRotationRoutes } from './lib/routes/worker-rotation.ts';
import { isExpectedRefusal, stepUpRoutes } from './lib/routes/step-up.ts';
import {
  ChallengeLedger,
  PasskeysChangedSignal,
  passkeyVerifier,
  StepUpRegistry,
  type DeviceKeyRotationPort,
  StepUpService,
} from './lib/step-up/index.ts';
import type { ApiRoute } from './lib/wire.ts';
import { WorkerKeyRotationService } from './lib/workers/rotation.ts';
import { stepUpProvider } from './step-up-provider.ts';

/**
 * What Access still needs from the host that no kernel port gives (sent to the lead): the app origins a passkey may
 * answer for, and the Ed25519 check a key rotation's proof needs (kernel wire). The daemon's identity and the client's
 * command name are not here: Access reads them from `kernel.identity`. The real ports replace this one by one.
 */
export interface AccessHost {
  allowedOrigins(): readonly string[];
  readonly ed25519: Ed25519Verifier;
}

export interface AccessRuntimeDeps {
  readonly kernel: KernelPorts;
  readonly gate: GateApi;
  /** Gate's host registry: a `--host` pairing code enrols a Tail host there instead of a device. */
  readonly hosts: HostEnroller;
  readonly connections: () => ConnectionsApi | undefined;
  readonly host: AccessHost;
  /** The plugin that staged an act's subject (`step-up.stages:<act>`), or nothing when no plugin provides it. */
  readonly stages?: (act: StagedStepUpAct) => StagedStepUp | undefined;
  /** Asks' view for this plugin, where a ferret's ask for a pairing is raised as a request; none while it cannot be reached. */
  readonly asks?: PairAskDeps['asks'];
}

interface Wired {
  readonly pairing: PairingService;
  readonly registry: PairingDeviceRegistry;
  readonly stepUp: StepUpService;
  readonly passkeyStore: StatePasskeyStore;
  readonly push: PushService;
  readonly routes: ReadonlyMap<string, RouteHandler>;
}

const DevicePrincipalSchema = z.object({ deviceId: PairedDeviceIdSchema, appSession: z.string().min(1) });
const PairRecordSchema = z.object({
  code: z.string(),
  deviceName: PairingDeviceNameSchema,
  deviceKey: DeviceKeySchema,
});

const routeKey = (route: Pick<ApiRoute, 'method' | 'path'>): string => `${route.method} ${route.path}`;

export class AccessRuntime {
  readonly #deps: AccessRuntimeDeps;
  /**
   * When a pairing code was live (see `PairingWindowPort`): owned HERE, not by the pairing service, so the port answers
   * truthfully before the service has opened — nothing can have been minted then — and the service writes into it.
   */
  readonly #pairingWindow: LiveWindowLedger;
  readonly #stepUpRegistry: StepUpRegistry;
  readonly #connections: LiveDeviceConnections;
  readonly #verifier: PasskeyVerifier;
  /** What ferrets ask for a pairing: no code in it (docs/pairing.md). */
  readonly pairAsks: PairAsks;
  /** The hourly cap on high-priority pushes: RAM, owned by this runtime, read through the kernel's clock. */
  readonly #highPushes: HighPushCap;
  #wired: Promise<Wired> | undefined;
  #current: Wired | undefined;
  #generation = 0;
  /** Whoever asked to hear of a generation move (Gate re-asks every open stream of the kind, G149). */
  readonly #watchers = new Set<() => void>();
  /** Every device revoked or expired by this run: `revoked` to Gate, never `unknown` (a device id is never reminted). */
  readonly #revoked = new Set<string>();

  constructor(deps: AccessRuntimeDeps) {
    this.#deps = deps;
    this.#pairingWindow = new LiveWindowLedger(() => deps.kernel.clock.nowMs());
    this.#stepUpRegistry = new StepUpRegistry(
      { nowMs: () => deps.kernel.clock.nowMs() },
      () => this.settings().stepUpWindowMinutes,
    );
    this.#highPushes = new HighPushCap({ nowMs: () => deps.kernel.clock.nowMs() });
    this.#connections = new LiveDeviceConnections(this.#stepUpRegistry);
    this.#verifier = passkeyVerifier(new WebCryptoPasskeyCrypto()) as unknown as PasskeyVerifier;
    this.pairAsks = new PairAsks({
      asks: () => deps.asks?.(),
      nowMs: () => deps.kernel.clock.nowMs(),
      ids: () => crypto.randomUUID().replaceAll('-', '').slice(0, 16),
      warn: message => deps.kernel.log.warn(message),
    });
  }

  /** The security settings in force: Gate's last good `gate.yaml`, or the shipped defaults (unlock on) when unknown. */
  settings(): SecuritySettings {
    return this.#deps.gate.policy()?.security ?? DEFAULT_SECURITY_SETTINGS;
  }

  ready(): Promise<Wired> {
    this.#wired ??= this.#wire().then(
      wired => {
        this.#current = wired;
        return wired;
      },
      (error: unknown) => {
        // Not kept: the next call tries again (a damaged file repaired, an identity port bound).
        this.#wired = undefined;
        throw error;
      },
    );
    return this.#wired;
  }

  async #wire(): Promise<Wired> {
    const { kernel, gate, host } = this.#deps;
    const clock = kernel.clock;
    const repository = new StatePairingRepository(kernel.state, new StateHeldDevices(kernel.state));
    const { daemonId, daemonName, binaries } = kernel.identity;
    const clientName = binaries.client;
    const state = await repository.open({ daemonId, daemonName });
    const registry = new PairingDeviceRegistry(state.daemonId, state.devices);
    const grantAudit = new JournalGrantAudit(kernel.state);
    const securityAudit = new JournalGrantAudit(kernel.state, 'security.changed');
    const vapid = new StateVapidKeys(kernel.state);
    const push = new PushService({
      store: new StatePushRepository(kernel.state),
      keys: vapid,
      transport: new WebPushFetchTransport(
        vapid,
        async (input, init) => await kernel.fetch.request(input, init),
        () => clock.nowMs(),
        (ms, fn) => clock.after(milliseconds(ms), fn),
      ),
      devices: new PairedPushDevices(repository),
      clock: { now: () => clock.now() },
      ids: { next: () => crypto.randomUUID() },
    });
    const passkeysChanged = new PasskeysChangedSignal(
      (ms, fn) => clock.after(milliseconds(ms), fn),
      (error, change) => {
        kernel.log.warn('a passkeys listener failed', {
          cause: change.cause,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
    let pairing: PairingService | undefined;
    const passkeyStore = new StatePasskeyStore(kernel.state);
    const rotation: DeviceKeyRotationPort = {
      keyIssuedAt: deviceId => pairing?.keyIssuedAt(deviceId),
      verify: async ({ transcriptHash, deviceId, deviceKey, proof }) =>
        await verifyDeviceProof(
          host.ed25519,
          deviceKey,
          proof,
          deviceRotateMessage(transcriptHash, deviceId, deviceKey),
        ),
      rotate: async ({ deviceId, deviceKey, transcriptHash }) => {
        if (pairing === undefined || !(await pairing.rotateDeviceKey(deviceId, deviceKey))) return false;
        // Every OTHER session the device holds lapses (4441) and reopens on the new key (R251).
        this.#connections.lapseDevice(deviceId, Buffer.from(transcriptHash).toString('hex'));
        await securityAudit.record({
          kind: 'device.key-rotated',
          actor: `device:${deviceId}`,
          changes: [`device.key-rotated=${deviceId}`],
          at: clock.now(),
        });
        this.#changed(deviceId, 'grants');
        return true;
      },
    };
    const stepUp = new StepUpService({
      store: passkeyStore,
      verifier: passkeyVerifier(new WebCryptoPasskeyCrypto()),
      registry: this.#stepUpRegistry,
      audit: grantAudit,
      challenges: new ChallengeLedger(),
      random: { bytes: length => crypto.getRandomValues(new Uint8Array(length)) },
      clock: { nowMs: () => clock.nowMs() },
      devices: {
        device: async deviceId => {
          const record = (await repository.list()).find(candidate => candidate.id === deviceId);
          return record === undefined ? undefined : { name: record.name, createdAt: record.createdAt };
        },
      },
      allowedOrigins: () => host.allowedOrigins(),
      relyingPartyName: 'Ferretry',
      // A getter: the owner can rename the machine (`config/host.yaml`), and a passkey made after reads the new name.
      get machineName() {
        return kernel.identity.daemonName;
      },
      clientName,
      announce: async notice => await push.notify({ payload: notice }),
      settings: () => this.settings(),
      // Per device (owner ruling 2026-12-17): a record that is gone or carries no flag asks, the safe reading.
      unlockOn: deviceId => pairing?.deviceUnlock(deviceId) ?? true,
      unlocks: this.#unlockWrites(new StateUnlockLedger(kernel.state, state.daemonId)),
      passkeysChanged,
      rotation,
    });
    pairing = new AccessPairingService(
      {
        daemonId: state.daemonId,
        // A getter, read at every mint and answer: a rename needs no restart.
        get daemonName() {
          return kernel.identity.daemonName;
        },
        // Asked at EVERY mint, never at build: the kernel binds after this is built and Connections may not be provided
        // yet, so a value read here once would freeze the fallback in for the life of the process.
        reach: () => this.#reach(kernel.log.warn.bind(kernel.log)),
        carriers: { current: () => this.#deps.connections()?.carriers() ?? [] },
        clock: { now: () => clock.nowMs() },
        liveWindow: this.#pairingWindow,
        cryptography: new NodePairingCryptography(),
        devices: repository,
        credentials: registry,
        // Revoking a device takes its notifications and its passkeys in the same act; standing sign-in rules are
        // Accounts', which hears `access.devices-changed` (`revoked`) and suspends them.
        deviceState: [push, stepUp],
        connections: this.#connections,
        // A worker dials out and stays: its live link is what keeps it from idling out (`PairingService.linked`).
        linked: deviceId => this.#connections.isLive(deviceId),
        audit: grantAudit,
        hosts: this.#deps.hosts,
        idleExpiryDays: () => this.settings().idleExpiryDays,
      },
      {
        log: async draft => await gate.audit(draft),
        // Built per alert, so the title names the machine as it is called now.
        alert: {
          newDevicePaired: async device =>
            await new PushNewDeviceAlert(push, kernel.identity.daemonName, sentence =>
              kernel.log.warn(sentence),
            ).newDevicePaired(device),
        },
        failures: sentence => kernel.log.warn(sentence),
      },
      (deviceId, change) => {
        gate.ownerValues?.revoke(deviceId);
        this.#revoked.add(deviceId);
        this.#changed(deviceId, change);
      },
    );
    const unlockNotice = await stepUp.restore();
    // Today's boot step: a grant unused for the idle period is removed before anything is served, and said once.
    const idleExpired = await pairing.expireIdleDevices();
    if (idleExpired > 0)
      kernel.log.info(
        `${idleExpired} paired device${idleExpired === 1 ? '' : 's'} unused for ${this.settings().idleExpiryDays} days ${idleExpired === 1 ? 'was' : 'were'} removed`,
      );
    const deviceGrants = new DeviceGrantService({
      devices: pairing,
      daemonWide: () => gate.policy()?.grants,
      audit: grantAudit,
      clock: { nowMs: () => clock.nowMs() },
      clientName,
      changed: () => {
        this.#connections.recheckAll();
        this.#moved();
      },
    });
    const deviceUnlocks = new DeviceUnlockService({
      devices: pairing,
      audit: grantAudit,
      clock: { nowMs: () => clock.nowMs() },
      changed: () => {
        this.#connections.recheckAll();
        this.#moved();
      },
    });
    const guard = gateGuard(gate, clientName);
    const routes = new Map<string, RouteHandler>();
    for (const route of [
      ...pairingRoutes(pairing, deviceGrants, deviceUnlocks, this.pairAsks),
      ...pairingRedirectRoutes(
        stateRedirectWriter(kernel.state, {
          nowMs: () => clock.nowMs(),
          after: (ms, fn) => clock.after(milliseconds(ms), fn),
        }),
      ),
      ...pushRoutes(push, guard),
      ...workerRotationRoutes(new WorkerKeyRotationService({ workers: pairing, rotation, now: () => clock.now() })),
      ...this.#stepUpRoutes(stepUp, grantAudit),
    ])
      routes.set(routeKey(route), route.handle);
    if (unlockNotice !== undefined) kernel.log.warn(unlockNotice);
    return { pairing, registry, stepUp, passkeyStore, push, routes };
  }

  /**
   * What to hand out right now. Connections owns the host-facing reach (`advertisement()`). Without it, the honest answer
   * is `none`: the code is still minted, the link is refused and the fix is named (P84). A Connections that is provided
   * but cannot answer says why in the log, because "no port" would otherwise hide a fault behind a configuration remedy.
   */
  #reach(warn: (sentence: string) => void): Pick<ConnectionAdvertisement, 'advertisement' | 'discoveredRelayUrl'> {
    const connections = this.#deps.connections();
    if (connections === undefined) return { advertisement: { kind: 'none', refusal: 'no-port' } };
    try {
      const advertised = connections.advertisement();
      return {
        advertisement: advertised.advertisement,
        ...(advertised.discoveredRelayUrl === undefined ? {} : { discoveredRelayUrl: advertised.discoveredRelayUrl }),
      };
    } catch (error) {
      warn(
        `Connections could not say how other devices reach this daemon, so no pairing link was made: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { advertisement: { kind: 'none', refusal: 'no-port' } };
    }
  }

  /** Every unlock or lock is persisted through the ledger: each one is a standing change Gate must re-admit on. */
  #unlockWrites(ledger: StateUnlockLedger): StateUnlockLedger {
    const write = ledger.write.bind(ledger);
    ledger.write = async unlocks => {
      this.#generation += 1;
      try {
        await write(unlocks);
      } finally {
        this.#notify();
      }
    };
    return ledger;
  }

  /**
   * The step-up routes, with each staged act's binding asked of its provider at the moment a device asks for the
   * challenge (G83, S90): absent provider, no challenge — the same as today's daemon built without that stage.
   */
  #stepUpRoutes(stepUp: StepUpService, journal: JournalGrantAudit): readonly ApiRoute[] {
    const stage = (act: StagedStepUpAct): StagedStepUp | undefined => this.#deps.stages?.(act);
    return stepUpRoutes(
      stepUp,
      { boundSubjectOf: id => stage('add-2fa-key')?.subjectOf?.(id, '') },
      { challengeOf: (id, deviceId) => stage('approve-sign-in-rule')?.challengeOf?.(id, deviceId) },
      { boundSubjectOf: (id, kind, deviceId) => stage('approve-paste-rule')?.subjectOf?.(id, deviceId, kind) },
      async note => {
        // A rejected verification is a security event; only the fixed refusal and proved device reach the journal.
        if (note.reason === 'not-verified' && note.deviceId !== undefined) {
          try {
            await journal.record({
              actor: `device:${note.deviceId}`,
              changes: ['passkey.verification-refused=not-verified'],
              at: this.#deps.kernel.clock.now(),
            });
          } catch {
            this.#deps.kernel.log.warn('a passkey refusal could not be journalled');
          }
        }
        const { log } = this.#deps.kernel;
        const line = `a passkey request was refused: ${note.reason}`;
        const fields = { request: note.request, ...(note.deviceId === undefined ? {} : { deviceId: note.deviceId }) };
        if (isExpectedRefusal(note.reason)) log.info(line, fields);
        else log.warn(line, fields);
      },
      // Said too: a device was handed registration options. Without it a press that got its options and then failed in
      // the browser left nothing in the log, and "no registration ever reached the machine" could not be told from it.
      note => {
        this.#deps.kernel.log.info('a device asked to add a passkey: registration options issued', {
          request: note.request,
          ...(note.deviceId === undefined ? {} : { deviceId: note.deviceId }),
        });
      },
      // And each registration it SENT, whatever its outcome (A555 r7): options issued with no attempt after them is a
      // ceremony that died in the browser, never a lost line. Names and ids only.
      note => {
        this.#deps.kernel.log.info(`a device sent a passkey registration: ${note.outcome}`, {
          request: note.request,
          outcome: note.outcome,
          ...(note.deviceId === undefined ? {} : { deviceId: note.deviceId }),
        });
      },
      async note => {
        await journal.record({
          actor: `device:${note.deviceId}`,
          changes: [`passkey.browser-failed=${note.ceremony}:${note.reason}`],
          at: this.#deps.kernel.clock.now(),
        });
      },
      this.#deps.gate.ownerValues,
    );
  }

  /** The standing of some device moved: bump the generation, then tell the watchers (the new standing is readable). */
  #moved(): void {
    this.#generation += 1;
    this.#notify();
  }

  /** Each watcher hears once per move; one that throws never stops the others. */
  #notify(): void {
    for (const watcher of [...this.#watchers]) {
      try {
        watcher();
      } catch {
        // A listener's failure is its own; the others still hear of the move.
      }
    }
  }

  #changed(device: string, change: 'paired' | 'revoked' | 'expired' | 'grants'): void {
    this.#moved();
    const parsed = PairedDeviceIdSchema.safeParse(device);
    if (parsed.success) this.#deps.kernel.events.publish(DevicesChanged, { device: parsed.data, change });
  }

  /** What `fy doctor` says about pushes: the devices enrolled now and the newest push this run made. */
  async pushHealth(): Promise<PushHealth> {
    const { push } = await this.ready();
    const latest = push.latestOutcome();
    return { enrolled: (await push.list()).length, ...(latest === undefined ? {} : { latest }) };
  }

  /** One handler per manifest route key; each waits for the services to open. */
  handler(key: string): RouteHandler {
    return async call => {
      let wired: Wired;
      try {
        wired = await this.ready();
      } catch (error) {
        const cause = error instanceof Error ? error.message : String(error);
        return errorResponse(503, `Access could not open its device grants: ${cause}.`, 'plugin_failed');
      }
      const handle = wired.routes.get(key);
      if (handle === undefined) return errorResponse(404, 'no Access route with that key', 'not_found');
      return await handle(call);
    };
  }

  // ─── the values Access provides ───────────────────────────────────────────────────────────────────────────────

  /** `session.modes:device`: a paired device opening a request or stream session with its key. */
  readonly deviceMode: SessionMode = {
    principalKind: 'device',
    holder: async proof => {
      const claim = DevicePrincipalSchema.safeParse(proof.body);
      if (!claim.success) return undefined;
      const wired = await this.ready();
      const key = await wired.pairing.deviceKey(claim.data.deviceId);
      return key === undefined ? undefined : ({ holder: claim.data.deviceId as HolderId, key } satisfies ModeHolder);
    },
    watch: (holder, watch) => {
      const release = this.#connections.track(
        holder,
        () => watch.revoked(),
        watch.appSession,
        () => watch.regranted(),
        {
          key: watch.session,
          end: () => watch.lapsed(),
        },
      );
      // The link's END is a worker's last sighting; a browser's is nothing (an open tab is not a person).
      return () => {
        release();
        this.#current?.pairing.linkEnded(holder);
      };
    },
    seen: holder => this.#current?.pairing.seen(holder),
    rotateBy: holder => {
      const at = this.#current?.stepUp.rotateBy(holder);
      return at === undefined ? undefined : instantFromEpochMs(at);
    },
  };

  /** `session.modes:pair`: one redemption of an invite inside a pre-auth session. */
  readonly pairMode: SessionMode = {
    principalKind: 'none',
    redeem: async (attempt: ModeRedemption): Promise<ModeRedeemed | 'refused'> => {
      const record = PairRecordSchema.safeParse(attempt.proof.body);
      if (!record.success) return 'refused';
      const wired = await this.ready();
      const result = await wired.pairing.redeemInSession(
        { ...record.data, prove: attempt.prove },
        // A direct arrival spends the five direct guesses keyed by its peer; every other carrier spends the separate
        // relay budget (P27, P93).
        (attempt.carrier as string) === 'direct' ? { kind: 'direct', rateLimitKey: attempt.peer } : { kind: 'relay' },
      );
      if (result.kind !== 'paired') return 'refused';
      this.#changed(result.response.deviceId, 'paired');
      // A host key is flagged so the session never lets its redeemer name an unnamed machine.
      return {
        outcome: 'paired',
        fields: { response: result.response, ...(result.host === true ? { host: true } : {}) },
      };
    },
  };

  /** `credentials:device`: what Gate asks about a device, synchronously, from memory. */
  readonly credentials: CredentialProvider<DeviceHolderStanding> = {
    standing: (holder, now) => {
      const wired = this.#current;
      if (wired === undefined) return 'unknown';
      const grants = wired.pairing.deviceGrants(holder);
      if (grants === undefined) return this.#revoked.has(holder) ? 'revoked' : 'unknown';
      const until = wired.stepUp.unlockedUntil(holder);
      const heldTo = wired.pairing.heldTo(holder);
      return {
        kind: 'device',
        holder,
        grants,
        platform: wired.pairing.isWorker(holder) ? 'worker' : 'browser',
        ...(heldTo === undefined ? {} : { heldTo }),
        ...(until === undefined || until <= epochMs(now) ? {} : { unlockedUntil: instantFromEpochMs(until) }),
      };
    },
    generation: () => this.#generation,
    /** Today's `recheckAll` on a grant change, pushed: each generation move tells the listener once, until cancelled. */
    watch: listener => {
      this.#watchers.add(listener);
      return () => {
        this.#watchers.delete(listener);
      };
    },
  };

  /** `step-up:device`: Gate's `StepUpWitness`, answered by Access's own step-up service (fail closed while none is open). */
  readonly witness: StepUpWitness = stepUpProvider(() => this.#current?.stepUp);

  /**
   * `PairingWindowPort`: whether a pairing code is, or was, live — yes or no, from the daemon's own ledger. No code, no id.
   */
  readonly pairingWindow: LiveWindowView = {
    live: () => this.#pairingWindow.live(),
    liveSince: sinceMs => this.#pairingWindow.liveSince(sinceMs),
  };

  /** What other plugins may ask of Access (Catalogs' verifier, Agenda's buzz). */
  readonly port: AccessApi = {
    devices: async () => await (await this.ready()).pairing.devices(),
    passkeys: this.#verifierProxy(),
    holdsPasskey: async deviceId => {
      const { passkeyStore, pairing } = await this.ready();
      if (pairing.deviceGrants(deviceId) === undefined) return false;
      return (await passkeyStore.list(deviceId)).length > 0;
    },
    holds: async (deviceId, credentialId) => {
      const { passkeyStore, pairing } = await this.ready();
      if (pairing.deviceGrants(deviceId) === undefined) return false;
      return (await passkeyStore.holder(credentialId)) === deviceId;
    },
    verifyStoredProof: async (proof, expectedChallenge) =>
      await (await this.ready()).stepUp.verifyStoredProof(proof, expectedChallenge),
    buzz: async (message: Buzz) => await this.buzzUnlessCancelled(message, () => false),
    clear: async (tags, except, ferret) => {
      const { push } = await this.ready();
      const payload = clearPayload(tags, ferret);
      if (payload === undefined) return 0;
      const result = await push.notify({ payload, ...(except === undefined ? {} : { exceptDevice: except }) });
      return result.delivered;
    },
  };

  /**
   * One buzz, sent through push. `cancelled` is read by the sender right before it dispatches, after its enrolment lookup:
   * a buzz whose ask closed meanwhile sends nothing, reaches nobody and gives its high-push slot back.
   */
  async buzzUnlessCancelled(message: Buzz, cancelled: () => boolean): Promise<number> {
    const { push } = await this.ready();
    // Parsed here, not trusted: an urgency or a hold time outside the schema is refused at the sender.
    const buzz = BuzzSchema.parse(message);
    // The hourly cap on high pushes, for EVERY plugin that buzzes: counted and decided in one synchronous step (no
    // `await` between them); past a cap the push still goes, at normal priority.
    const slot = buzz.urgency === 'high' ? this.#highPushes.take(buzz.ferret) : undefined;
    let delivered = 0;
    try {
      const result = await push.notify(
        {
          payload: buzzPayload(buzz),
          ...(buzz.exceptDevice === undefined ? {} : { exceptDevice: buzz.exceptDevice }),
          ...(slot?.high === true ? { urgency: 'high' as const } : {}),
          ...(buzz.ttlSeconds === undefined ? {} : { ttlSeconds: Math.min(buzz.ttlSeconds, PUSH_URGENT_TTL_SECONDS) }),
        },
        undefined,
        cancelled,
      );
      delivered = result.delivered;
      return delivered;
    } finally {
      // A slot is spent only on a push that reached a device.
      if (delivered === 0) slot?.refund();
    }
  }

  #verifierProxy(): PasskeyVerifier {
    return {
      verifyRegistration: async input => await this.#verifier.verifyRegistration(input),
      verifyAssertion: async input => await this.#verifier.verifyAssertion(input),
    };
  }
}

/**
 * The audited pairing service, telling the runtime when a grant is gone: a revocation (a route names its actor) or the
 * daemon's own idle expiry (no actor). Decided from the registry before and after, so a purge that fails after the
 * grant was removed — the parent throws then — is still reported as the revocation it was.
 */
class AccessPairingService extends AuditedPairingService {
  constructor(
    options: ConstructorParameters<typeof AuditedPairingService>[0],
    audit: ConstructorParameters<typeof AuditedPairingService>[1],
    private readonly gone: (deviceId: string, change: 'revoked' | 'expired') => void,
  ) {
    super(options, audit);
  }

  override async revokeDevice(id: string, actor?: string): Promise<boolean> {
    const held = this.deviceGrants(id) !== undefined;
    try {
      return await super.revokeDevice(id, actor);
    } finally {
      if (held && this.deviceGrants(id) === undefined) this.gone(id, actor === undefined ? 'expired' : 'revoked');
    }
  }
}

/**
 * The grants decision the push routes render (today's `CapabilityGuard` over the daemon-wide document): Gate's
 * policy in force AND the caller's own device record, from the presentation Gate stamped on the call.
 */
function gateGuard(gate: GateApi, clientName: string): CapabilityGuard {
  const evaluate = (presentation: Parameters<CapabilityGuard['decide']>[1]): GrantEvaluation => ({
    grants: gate.policy()?.grants,
    governed: isGovernedCaller({ loopback: presentation.local }),
    hostLocal: presentation.local,
    stepUp: presentation.stepUp,
    ...(presentation.useAsksStepUp === undefined ? {} : { useAsksStepUp: presentation.useAsksStepUp }),
    ...(isGovernedCaller({ loopback: presentation.local }) && presentation.deviceGrants !== undefined
      ? { device: presentation.deviceGrants }
      : {}),
  });
  return {
    decide: (demand, presentation) => decideCapability(demand, evaluate(presentation)),
    governance: presentation => {
      const evaluation = evaluate(presentation);
      return { governed: evaluation.governed, decide: demand => decideCapability(demand, evaluation) };
    },
    explain: (demand, refusal) => describeGrantRefusal(demand, refusal, clientName),
  };
}

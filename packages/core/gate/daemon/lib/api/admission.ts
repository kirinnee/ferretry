import {
  type Actor,
  type Admission,
  type AdmissionDecision,
  type AdmissionInput,
  type ApiRequest,
  type ApiResponse,
  arrivedLocal,
  arrivedOnHost,
  arrivedPrivileged,
  type CallStanding,
  type CapabilityDemand,
  type ConfigAccessJudgement,
  type ConfigSetAct,
  type ConfigSetActRequest,
  type ConfigAccessVerdict,
  type ConfigWriteJudgement,
  type RootWriteJudgement,
  CONNECTOR_GRANT_PATTERN,
  decodeParameter,
  errorResponse,
  headerValue,
  type InventoryEntry,
  type InventorySurfaces,
  jsonResponse,
  type MemberStanding,
  type PluginInventory,
  PASSKEY_SKIPPED_REASON,
  PROTOCOL,
  type RecordedCall,
  type RouteParameters,
  type ScopedRoute,
  type SecretSendNote,
  type ConfigReturnNote,
  type SessionPrincipal,
  type HolderId,
} from '@ferretry/kernel/contract';
import { epochMs, type Instant } from '@ferretry/std';
import { actCovers } from '../../../contract/claimed-standings.ts';
import {
  type ApiActor,
  type AuditDraft,
  AUDIT_KINDS,
  type AuthenticatedCredential,
  type CallerGovernance,
  type CapabilityPresentation,
  type ClaimFreshStepUp,
  type ClaimStoredProof,
  type CredentialProvider,
  callerIsAgent,
  cap,
  demandNeedsStepUp,
  type DeviceHolderStanding,
  type EveryCallerStepUpAct,
  DEVICE_HELD_CODE,
  type FerretBearerDirectory,
  LIMITED_DEVICE_GRANTS,
  type GateConfig,
  grantRefusalCode,
  type InventoryViewer,
  isFerretCall,
  openLooseningAct,
  type MachineSkippableStepUpAct,
  type MemberHolderStanding,
  OWNER_ONLY_CODE,
  ownerOnlyWords,
  type PluginSurfaces,
  projectInventory,
  STEP_UP_REQUIRED_CODE,
  STEP_UP_SUBJECTS,
  type StepUpAct,
  type StepUpRequiredBody,
  type StepUpSubject,
  type StepUpSubjectOf,
  stepUpKeepsProof,
  stepUpReturnsValue,
  stepUpSkippableAtMachine,
  type StoredProofStepUpAct,
  type TokenClass,
  UNLOCK_REQUIRED_CODE,
  WORKER_NOT_ADMITTED_CODE,
  WORKER_ONLY_CODE,
  type WardenRemedyAuthorizer,
  type WardenRemedyDecision,
  type WardenRemedyGrant,
} from '../../../contract/index.ts';
import { auditActorOf } from '../audit/policy.ts';
import { configReturnedDraft, recordedCallDraft, secretSentDraft } from '../audit/recorder.ts';
import { judgeAgentCall, judgeLooseningWrite } from '../policy/config-judge.ts';
import { judgeConfigAccess } from '../policy/config-access.ts';
import { judgeRootWrite } from '../policy/root-write.ts';
import type { FailClosedStepUps } from '../step-up/witness.ts';
import { resolveApiActor } from './actor.ts';
import {
  type Authentication,
  authenticate,
  bearerToken,
  ferretBearerUndecided,
  type FerretTokenRefusal,
  type GateTokens,
} from './authentication.ts';
import { type CapabilityGuard, grantGuard, intersectGrants } from './capability.ts';
import { ferretInPath, heldRoute } from './held-devices.ts';

/** The pane's own ferret id, so an in-pane caller on the admin token is attributed to itself (today's header name). */
export const SESSION_ID_HEADER = 'x-ferretry-session-id';
/** Client self-identification (`cli`), which is what tells `admin-cli` from `admin-ui`. */
export const CLIENT_HEADER = 'x-ferretry-client';
/**
 * The per-assignment capability a warden presents to exercise a remedy. IT REFINES, IT NEVER ESTABLISHES: what makes a
 * caller a warden is the token it authenticated with, and nothing else.
 */
const WARDEN_CAPABILITY_HEADER = 'x-fy-warden-capability';

/** Everything admission reads, each a live answer asked per call; none of it comes from the request body. */
export interface GateAdmissionDeps {
  /** The host's tokens; `undefined` until they are loaded, which refuses every bearer (fail closed). */
  readonly tokens: () => GateTokens | undefined;
  /** `bearers:ferret`, or `undefined` while Ferrets is off: no ferret token authenticates. */
  readonly ferrets: () => FerretBearerDirectory | undefined;
  /** `credentials:device` / `credentials:member`, or `undefined` while the taking plugin is off (R605). */
  readonly devices: () => CredentialProvider<DeviceHolderStanding> | undefined;
  readonly members: () => CredentialProvider<MemberHolderStanding> | undefined;
  /** `gate.yaml` in effect, or `undefined` when undetermined (every governed caller is refused). */
  readonly policy: () => GateConfig | undefined;
  /**
   * The warden-remedy authorizer. No hook supplies one in the frozen contract yet, so it is absent and every remedy
   * route refuses a warden `warden_remedy_unwired` — today's answer for a table served without one.
   */
  readonly remedies?: () => WardenRemedyAuthorizer | undefined;
  /** `step-up:device` (Access), read live and fail closed: no provider holds nothing and must unlock. */
  readonly stepUps: FailClosedStepUps;
  readonly now: () => Instant;
  /** Told about a refused ferret token (`ferret.credential-refused`). Never throws into the call. */
  readonly refused: (draft: AuditDraft) => void;
  /** Where a descriptor-declared record of an admitted call goes (`recorded`). */
  readonly recorded?: (draft: AuditDraft) => void;
  /** Where the record of a change the daemon put back goes: done when its line stands, one line however often it comes (`AuditLog.recordOnce`). */
  readonly recordedOnce?: (draft: AuditDraft) => Promise<void>;
  /** The kind of a config file named by its path under `config/` (the plugin that declares it), for a record. */
  readonly configKind?: (path: string) => string | undefined;
  /** The binary's name, for refusal sentences that name a command. */
  readonly clientName: string;
}

/** Whether a route is served before authentication is attempted — the public shortcut (today's `servedPublicly`). */
const servedPublicly = (route: ScopedRoute): boolean =>
  route.minimum === 'none' &&
  route.wardenRemedy === undefined &&
  route.caller === 'any' &&
  route.principal === undefined;

/** A worker machine on a route that is not a worker route: the one answer, whatever else the route would ask. */
const workerNotAdmitted = (request: ApiRequest): AdmissionDecision<never> =>
  refused(
    errorResponse(
      403,
      `a worker machine may only use its own link, not ${request.method} ${request.path}`,
      WORKER_NOT_ADMITTED_CODE,
    ),
  );

/** Anyone but a registered worker machine on a worker route. */
const workerOnly = (request: ApiRequest): AdmissionDecision<never> =>
  refused(
    errorResponse(403, `only a registered worker machine may use ${request.method} ${request.path}`, WORKER_ONLY_CODE),
  );

/** A device held to tags, off its list: the one answer, whatever else the route would ask. */
const deviceHeld = (request: ApiRequest): AdmissionDecision<never> =>
  refused(
    errorResponse(
      403,
      `this device may only read the ferrets it was given, not ${request.method} ${request.path}`,
      DEVICE_HELD_CODE,
    ),
  );

/** Today's `meetsMinimum`. */
function meetsMinimum(tokenClass: TokenClass, minimum: ScopedRoute['minimum']): boolean {
  switch (minimum) {
    case 'none':
    case 'authenticated':
      return true;
    case 'operator':
      return tokenClass !== 'warden';
    case 'admin-token':
      return tokenClass === 'admin';
  }
}

const refused = (response: ApiResponse): AdmissionDecision<never> => ({ outcome: 'refused', response });

const forbidden = (request: ApiRequest, words = 'the request may not use'): AdmissionDecision<never> =>
  refused(errorResponse(403, `${words} ${request.method} ${request.path}`, 'forbidden'));

/** The one refusal a call of a kind no provider answers for gets (R605, G140): the same words as a stranger's. */
const UNAUTHORIZED = (): ApiResponse => errorResponse(401, 'unauthorized', 'unauthorized');

/** Who an act runs as, stamped from the credential (§4.7): a plugin cannot choose it. */
function actOf(authentication: Authentication, actor: ApiActor | undefined): Actor {
  if (authentication.kind === 'anonymous') return 'owner-viewer';
  if (authentication.tokenClass === 'warden') return 'warden';
  if (callerIsAgent(authentication, actor)) return 'ferret';
  return actor === 'admin-cli' ? 'owner-tools' : 'owner-viewer';
}

/** What a device's provider says about the principal right now. */
type DeviceAnswer =
  | { readonly kind: 'device'; readonly standing: DeviceHolderStanding }
  | { readonly kind: 'undetermined' }
  | { readonly kind: 'refused' };

/**
 * Gate's admission (§7.1): today's `authorizeRequest`, step for step, on the kernel's request. THE ORDER IS
 * STRUCTURAL: there is no branch below that produces `admitted` for a call an earlier step refused.
 *
 * 1. a member principal is refused here (its own table admits it);
 * 2. the public shortcut, for a route that asks nothing (privileged arrival still enforced);
 * 3. authenticate: the kernel's principal for a device, the bearer by hash for admin, warden and ferret;
 * 4. a ferret token naming another ferret in the header is `401 session_mismatch`, audited;
 * 5. derive the actor from the token class alone;
 * 6. a person route refuses every agent (`403 owner_only`), before the minimum;
 * 7. the credential minimum and `privilegedOnly`;
 * 8. the unlock, for a proved device off the host;
 * 9. the operator's grant (daemon-wide ∧ device), which can only take away;
 * 10. the warden remedy, asked only of a caller the token class proved to be a warden.
 */
export class GateAdmission implements Admission {
  readonly #guard: CapabilityGuard;
  readonly #listeners = new Set<() => void>();

  constructor(private readonly deps: GateAdmissionDeps) {
    this.#guard = grantGuard(() => deps.policy()?.grants, deps.clientName);
  }

  /** The kernel asks after the route's final check; neither token is handed to the connector. */
  maskHostCredentials(text: string): string | undefined {
    const tokens = this.deps.tokens();
    if (tokens === undefined || tokens.admin === '') return undefined;
    let masked = text;
    for (const token of [tokens.admin, tokens.warden])
      if (token !== undefined && token !== '') masked = masked.split(token).join('[redacted]');
    return masked;
  }

  admit(input: AdmissionInput & { readonly table: 'route' | 'socket' | 'tool' }): AdmissionDecision {
    const decision = this.#authorize(input.descriptor, input.request, input.params, input.table);
    if (decision.outcome === 'refused') return decision;
    const reference = input.params.get('ferretId');
    if (
      reference !== undefined &&
      ((input.table === 'socket' &&
        (input.descriptor.capability?.capability === 'terminal' ||
          /\/shared-draft\/stream\/?$/u.test(input.descriptor.path) ||
          /\/shared-draft\/stream\/?(?:\?|$)/u.test(input.request.path))) ||
        !['GET', 'HEAD', 'OPTIONS'].includes(input.request.method))
    ) {
      const decoded = decodeParameter(reference);
      if (decoded === undefined) return refused(errorResponse(400, 'invalid ferret id', 'bad_request'));
      const ferrets = this.deps.ferrets();
      if (ferrets?.mutationReady?.() === false)
        return refused(
          errorResponse(503, 'The moved-away fence could not be checked; try again.', 'fence_unavailable'),
        );
      const reason = ferrets?.mutationRefusal?.(decoded);
      if (reason !== undefined) return refused(errorResponse(409, reason, 'moved_away'));
    }
    return decision;
  }

  readmit(request: ApiRequest, descriptor: ScopedRoute): boolean {
    const reference = /^\/v1\/ferrets\/([^/]+)(?:\/|$)/u.exec(request.path)?.[1];
    if (
      (descriptor.capability?.capability === 'terminal' ||
        /\/shared-draft\/stream\/?$/u.test(descriptor.path) ||
        /\/shared-draft\/stream\/?(?:\?|$)/u.test(request.path)) &&
      reference !== undefined &&
      (decodeParameter(reference) === undefined ||
        this.deps.ferrets()?.mutationReady?.() === false ||
        this.deps.ferrets()?.mutationRefusal?.(decodeParameter(reference) ?? '') !== undefined)
    )
      return false;
    // No path parameters on a re-ask: only a warden remedy reads them, and readmit re-asks the descriptor, not one call.
    return this.#authorize(descriptor, request, new Map()).outcome === 'admitted';
  }

  /** The kernel's watch (G149): told on every policy generation change so open streams are re-asked at once. */
  watch(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** The policy in effect moved: tell every watcher. A watcher that throws never stops the others. */
  policyChanged(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener();
      } catch {
        // The host's re-ask is its own; a failing listener does not hide the change from the next.
      }
    }
  }

  /**
   * Told by the kernel once per call after the handler of a descriptor that says `audit: { record }`, with the final
   * status and the answer as built (today's audited-route decorator, `recorder.ts`). Never the request body. AN AUDIT
   * WRITE NEVER DECIDES AN OUTCOME: it is fired and forgotten, and its failure is the audit log's to report.
   */
  recorded(call: RecordedCall): void {
    try {
      const draft = recordedCallDraft(call, {
        ...(this.deps.configKind === undefined ? {} : { configKind: this.deps.configKind }),
      });
      if (draft !== undefined) this.deps.recorded?.(draft);
    } catch {
      // The audit log reports its own failures; the answer is already decided.
    }
  }

  /**
   * Told by the kernel for every secret a plugin's request carried (`kernel.secrets.send`): `secrets.used`, by the
   * secret's name, the plugin and the host (`secretSentDraft`) — never a value. Fired and forgotten like `recorded`.
   */
  secretSent(note: SecretSendNote): void {
    try {
      this.deps.recorded?.(secretSentDraft(note));
    } catch {
      // The audit log reports its own failures; the send is already answered.
    }
  }

  /**
   * Told by the kernel when the daemon alone put a ferret-asked change back (`configReturnedDraft`): `fleet.configured`, the
   * ask's id and the titles — never a value. Done when the line stands: the kernel forgets the change only then.
   */
  async configReturned(note: ConfigReturnNote): Promise<void> {
    try {
      await this.deps.recordedOnce?.(configReturnedDraft(note));
    } catch {
      // The audit log reports its own failures; the file is already back.
    }
  }

  /** The kernel's config routes, asked per file: today's grants by file kind (`policy/config-access.ts`). */
  judgeConfigAccess(input: ConfigAccessJudgement): ConfigAccessVerdict {
    return judgeConfigAccess(input);
  }

  /**
   * ONE act for a list of held edits, its passkey bound to the list (`openLooseningAct` with the subject): the kernel is a
   * leaf and asks here. A ferret is refused; somebody at the machine claims nothing; a governed device without a proof proved
   * for exactly this subject is answered `403 grant_step_up_required` naming it.
   */
  openConfigSetAct(input: ConfigSetActRequest): ConfigSetAct {
    const standing = input.standing;
    if (standing === undefined)
      return {
        allowed: false,
        response: errorResponse(403, 'this call has no standing to confirm a list of changes', 'forbidden'),
      };
    if (input.actor === 'ferret' || input.actor === 'warden' || isFerretCall(standing))
      return {
        allowed: false,
        response: errorResponse(
          403,
          'an agent cannot confirm a configuration change; the owner confirms it',
          'forbidden',
        ),
      };
    const act = openLooseningAct(standing, 'allow these changes', input.subject);
    if ('refused' in act) return { allowed: false, response: act.refused };
    return { allowed: true, end: () => act.end() };
  }

  judgeRootWrite(input: RootWriteJudgement): boolean {
    return judgeRootWrite({ ...input, standing: this.#liveStanding(input.standing) });
  }

  /**
   * A plugin's own loosening config write (`kernel.config.write`/`remove`): today's held-loosening rule. A secret add
   * (`ConfigPort.writeAsCaller`) is judged from the standing as it is NOW, not as it was at admission: the work a call
   * spawns can write long after the call ended, so a device revoked, locked, or stripped of a grant since holds.
   */
  judgeConfigWrite(input: ConfigWriteJudgement): 'apply' | 'hold' {
    if (input.agentCall === true) return judgeAgentCall({ ...input, standing: this.#liveStanding(input.standing) });
    if (input.secretAdd !== true) return judgeLooseningWrite(input);
    return judgeLooseningWrite({ ...input, standing: this.#liveStanding(input.standing) });
  }

  /** Re-read live grants and unlock, retaining admission's claim functions so one proof remains one act. */
  #liveStanding(standing: CallStanding | undefined): CallStanding | undefined {
    const presentation = standing?.presentation;
    if (standing === undefined || presentation === undefined) return undefined;
    // A route that asked for no grant standing (no capability, no `consultsGrants`) has none to read: undetermined.
    if (standing.governance === undefined) return standing;
    const credential = standing.credential;
    if (credential?.kind !== 'authenticated' || credential.tokenClass !== 'device')
      return { ...standing, governance: this.#guard.governance(presentation) };
    const principal = credential.principal;
    const answer = this.#device(principal);
    if (answer.kind !== 'device') return undefined;
    const subject: StepUpSubject = {
      deviceId: principal.holder,
      appSession: principal.appSession ?? principal.session,
    };
    const policy = this.deps.policy();
    const unlocked =
      this.deps.stepUps.skipsPasskey ||
      (answer.standing.unlockedUntil !== undefined && answer.standing.unlockedUntil > this.deps.now());
    if (this.#unlockRequired(policy, subject, unlocked)) return undefined;
    const live: CapabilityPresentation = {
      ...presentation,
      // A zero-minute window is spent at admission. The proof claimed for THIS open act still covers its write;
      // grants, revocation and locking above remain live, and end() removes this coverage.
      stepUp: actCovers(standing.claimFreshStepUp) || this.deps.stepUps.held(subject),
      freshStepUp: this.deps.stepUps.freshlyHeld(subject),
      useAsksStepUp: policy === undefined || policy.security.stepUpOnActions,
      deviceGrants: answer.standing.grants,
    };
    return { ...standing, presentation: live, governance: this.#guard.governance(live) };
  }

  /**
   * Whether this device must unlock the machine before it is served. PER DEVICE (owner ruling 2026-12-17): Access
   * answers it (`StepUpWitness.unlockRequired`), knowing the device's own setting, the machine-wide `unlockOnOpen`
   * master switch and the device's last unlock, so this reads NEITHER setting itself. The one thing it keeps is the
   * stricter reading of an UNDETERMINED policy: with no `gate.yaml` in effect a device that has not unlocked is not served.
   */
  #unlockRequired(policy: GateConfig | undefined, subject: StepUpSubject, unlocked: boolean): boolean {
    return (policy === undefined && !unlocked) || this.deps.stepUps.unlockRequired(subject);
  }

  admitMember(input: AdmissionInput & { readonly table: 'member' }): AdmissionDecision<MemberStanding> {
    const principal = input.request.principal;
    if (principal?.kind !== 'member' && principal?.kind !== 'guest') return forbidden(input.request);
    if ((principal.kind === 'guest') !== (input.descriptor.member === 'guest')) return forbidden(input.request);
    const provider = this.deps.members();
    let standing: MemberHolderStanding | 'unknown' | 'revoked';
    try {
      standing = provider === undefined ? 'revoked' : provider.standing(principal.holder, this.deps.now());
    } catch {
      standing = 'revoked';
    }
    if (typeof standing !== 'object') return refused(UNAUTHORIZED());
    const descriptor = input.descriptor;
    if (descriptor.member === 'unlocked') {
      const until = standing.unlockedUntil;
      if (until === undefined || until <= this.deps.now())
        // R617: a locked member is 403 member_locked (a gone key was 401 above).
        return refused(errorResponse(403, 'unlock this registry with your passkey first', 'member_locked'));
    }
    if (descriptor.registry === 'path') {
      const registry = input.params.get('registryId') ?? input.params.get('registry');
      // R617: a registry this member was not given reads as absent.
      if (registry === undefined || !standing.registries.includes(registry))
        return refused(errorResponse(404, 'there is no such registry', 'not_found'));
    }
    return {
      outcome: 'admitted',
      standing: {
        principal: principal as SessionPrincipal & { readonly kind: 'member' | 'guest' },
        member: standing,
        session: principal.session,
      },
      actor: 'owner-viewer',
    };
  }

  inventory(
    request: ApiRequest,
    entries: readonly InventoryEntry[],
    surfaces: InventorySurfaces,
  ): readonly InventoryEntry[] {
    return this.project(request, { protocol: PROTOCOL, plugins: [...entries] }, surfaces).plugins;
  }

  /** §9.6: the inventory as this caller may see it. A refused caller sees nothing. */
  project(request: ApiRequest, inventory: PluginInventory, surfaces: PluginSurfaces): PluginInventory {
    const projection = projectInventory(inventory, this.#viewerOf(request), surfaces);
    return projection.outcome === 'shown' ? projection.inventory : { protocol: PROTOCOL, plugins: [] };
  }

  #viewerOf(request: ApiRequest): InventoryViewer {
    if (request.arrival.kind === 'door') return { kind: 'none' };
    if (request.principal?.kind === 'member' || request.principal?.kind === 'guest') return { kind: 'member' };
    const authentication = this.#authenticate(request);
    if (authentication.kind === 'anonymous') return { kind: 'none' };
    switch (authentication.tokenClass) {
      case 'connector':
        return this.#governedViewer();
      case 'admin':
        return arrivedOnHost(request, true) ? { kind: 'owner' } : this.#governedViewer();
      case 'ferret':
        return { kind: 'ferret' };
      case 'warden':
        return { kind: 'warden' };
      case 'device': {
        const answer = this.#device(authentication.principal);
        const daemonWide = this.deps.policy()?.grants;
        if (
          answer.kind !== 'device' ||
          daemonWide === undefined ||
          answer.standing.platform === 'worker' ||
          answer.standing.heldTo !== undefined
        )
          return { kind: 'none' };
        return { kind: 'device', grants: intersectGrants(daemonWide, answer.standing.grants) };
      }
    }
  }

  /** The admin token off the host is governed by the daemon-wide half alone. */
  #governedViewer(): InventoryViewer {
    const daemonWide = this.deps.policy()?.grants;
    return daemonWide === undefined ? { kind: 'none' } : { kind: 'device', grants: daemonWide };
  }

  #device(principal: SessionPrincipal): DeviceAnswer {
    const provider = this.deps.devices();
    if (provider === undefined) return { kind: 'refused' };
    try {
      const standing = provider.standing(principal.holder, this.deps.now());
      if (standing === 'revoked') return { kind: 'refused' };
      if (standing === 'unknown') return { kind: 'undetermined' };
      // A device held to tags has the fleet to use and nothing else, whatever its record says.
      if (standing.heldTo !== undefined && standing.grants !== undefined)
        return { kind: 'device', standing: { ...standing, grants: LIMITED_DEVICE_GRANTS } };
      return { kind: 'device', standing };
    } catch {
      return { kind: 'refused' };
    }
  }

  /** The refusal of a device held to tags, or nothing when it is held to none or this very call is on its list. */
  #heldOff(
    { heldTo }: DeviceHolderStanding,
    descriptor: ScopedRoute,
    request: ApiRequest,
  ): AdmissionDecision<never> | undefined {
    if (heldTo === undefined) return undefined;
    const row = heldRoute(descriptor.method, descriptor.path);
    if (row === undefined || request.method !== descriptor.method) return deviceHeld(request);
    for (const word of request.query.keys()) if (!Object.hasOwn(row.query ?? {}, word)) return deviceHeld(request);
    if (row.kind === 'open') return undefined;
    const ferret = ferretInPath(descriptor.path, request.path);
    if (ferret !== undefined && this.#carries(ferret, heldTo)) return undefined;
    // The words of a ferret that does not exist, so nothing tells the two apart.
    return refused(errorResponse(404, `no ferret ${ferret ?? ''}`.trim(), 'not-found'));
  }

  /** Whether a PERSON gave this ferret one of these tags. A tag set by a device that is itself held, or no longer paired, opens nothing. */
  #carries(ferret: string, tags: readonly string[]): boolean {
    try {
      return (this.deps.ferrets()?.tagsByPeople?.(ferret) ?? []).some(
        each => tags.includes(each.tag) && (each.device === undefined || this.#mayOpen(each.device)),
      );
    } catch {
      return false;
    }
  }

  #mayOpen(device: string): boolean {
    const standing = this.deps.devices()?.standing(device as HolderId, this.deps.now());
    return typeof standing === 'object' && standing.platform !== 'worker' && standing.heldTo === undefined;
  }

  /** A ferret bearer Ferrets has not loaded its tokens to judge yet: retryable, and never the 401 a pane's pump counts. */
  #stillStarting(request: ApiRequest): ApiResponse | undefined {
    if (request.arrival.kind === 'door') return undefined;
    const bearer = bearerToken(headerValue(request, 'authorization'));
    const undecided = ferretBearerUndecided(this.deps.ferrets(), {
      ...(bearer === undefined ? {} : { bearer }),
      privilegedLocal: request.arrival.kind === 'local' && request.arrival.privileged,
    });
    return undecided
      ? jsonResponse({ error: 'the daemon is still starting; try again in a moment', code: 'daemon_starting' }, 503, {
          'retry-after': '2',
        })
      : undefined;
  }

  #authenticate(request: ApiRequest): Authentication {
    if (request.arrival.kind === 'door') return { kind: 'anonymous' };
    if (request.arrival.kind === 'delegated')
      return request.arrival.by === 'connector' && CONNECTOR_GRANT_PATTERN.test(request.arrival.grant)
        ? { kind: 'authenticated', tokenClass: 'connector', grant: request.arrival.grant }
        : { kind: 'anonymous' };
    const principal = request.principal;
    if (principal !== undefined) {
      // A DEVICE IS WHOEVER ITS SESSION PROVED, while its provider still holds it. A session's call carries no
      // `authorization` of its own, so there is no second credential to disagree with it.
      if (principal.kind !== 'device') return { kind: 'anonymous' };
      return this.#device(principal).kind === 'refused'
        ? { kind: 'anonymous' }
        : { kind: 'authenticated', tokenClass: 'device', principal };
    }
    const bearer = bearerToken(headerValue(request, 'authorization'));
    const authentication = authenticate(this.deps.tokens(), this.deps.ferrets(), {
      ...(bearer === undefined ? {} : { bearer }),
      privilegedLocal: request.arrival.kind === 'local' && request.arrival.privileged,
    });
    // A warden token is honoured off this host only when `gate.yaml` says a remote warden is (G103).
    if (
      authentication.kind === 'authenticated' &&
      authentication.tokenClass === 'warden' &&
      !arrivedLocal(request) &&
      this.deps.policy()?.warden.remote !== true
    )
      return { kind: 'anonymous' };
    return authentication;
  }

  #authorize(
    descriptor: ScopedRoute,
    request: ApiRequest,
    params: RouteParameters,
    table?: 'route' | 'socket' | 'tool',
  ): AdmissionDecision {
    // Public listeners carry no Gate credential or session principal, whatever Authorization says.
    if (request.arrival.kind === 'door')
      return servedPublicly(descriptor) && descriptor.privilegedOnly !== true && descriptor.capability === undefined
        ? { outcome: 'admitted', standing: {}, actor: 'owner-viewer' }
        : refused(UNAUTHORIZED());
    // A MEMBER IS REFUSED BY THE MAIN TABLE BEFORE ANYTHING ELSE, the public shortcut included.
    if (request.principal?.kind === 'member' || request.principal?.kind === 'guest') return forbidden(request);
    if (request.arrival.kind !== 'delegated' && servedPublicly(descriptor)) {
      // A WORKER'S SESSION IS REFUSED HERE TOO: its one door is its own route, so a public read is not another.
      if (request.principal?.kind === 'device') {
        const answer = this.#device(request.principal);
        if (answer.kind === 'device' && answer.standing.platform === 'worker') return workerNotAdmitted(request);
        // A DEVICE HELD TO TAGS has its list here too: a public read is no way around it.
        const held = answer.kind === 'device' ? this.#heldOff(answer.standing, descriptor, request) : undefined;
        if (held !== undefined) return held;
      }
      if (descriptor.privilegedOnly === true && !(request.arrival.kind === 'local' && request.arrival.privileged))
        return forbidden(request);
      return { outcome: 'admitted', standing: {}, actor: 'owner-viewer' };
    }

    const authentication = this.#authenticate(request);
    if (authentication.kind === 'anonymous') return refused(this.#stillStarting(request) ?? UNAUTHORIZED());

    // A FERRET TOKEN NAMES ITS OWN FERRET, so a header naming any other one is a forged attribution.
    if (authentication.tokenClass === 'ferret') {
      const claimed = headerValue(request, SESSION_ID_HEADER)?.trim() ?? '';
      if (claimed !== '' && claimed !== authentication.ferret) {
        this.#refusedFerret({
          reason: 'session_mismatch',
          ferret: authentication.ferret,
          route: `${request.method} ${request.path}`,
        });
        return refused(
          errorResponse(
            401,
            `this ferret token names its own ferret, and ${SESSION_ID_HEADER} names a different one; drop the header — the daemon reads who you are from the token`,
            'session_mismatch',
          ),
        );
      }
    }

    // THE AGENT TOOL DOOR ACTS ONLY FOR THE FERRET ITS OWN TOKEN NAMES (S61, R-0246): the tool table is that door's, and
    // there a header cannot choose who the caller is, whatever other credential carries it.
    if (
      table === 'tool' &&
      authentication.tokenClass !== 'ferret' &&
      (headerValue(request, SESSION_ID_HEADER)?.trim() ?? '') !== ''
    )
      return refused(
        errorResponse(
          403,
          `the agent tools act for the ferret whose own token is presented; ${SESSION_ID_HEADER} cannot name one for any other credential`,
          'session_header_refused',
        ),
      );

    const actor = resolveApiActor({
      tokenClass: authentication.tokenClass,
      ...(authentication.tokenClass === 'connector' ? { grant: authentication.grant } : {}),
      ...(authentication.tokenClass === 'device' ? { holder: authentication.principal.holder } : {}),
      ...(authentication.tokenClass === 'ferret'
        ? { ferret: authentication.ferret }
        : { ferret: headerValue(request, SESSION_ID_HEADER) }),
      client: headerValue(request, CLIENT_HEADER),
    });

    // A PERSON-ONLY ROUTE REFUSES AN AGENT HERE, before the minimum, any handler or any read of the body (G11).
    if (descriptor.caller !== 'any' && callerIsAgent(authentication, actor))
      return refused(
        errorResponse(
          403,
          `${ownerOnlyWords(`may use ${request.method} ${request.path}`)}${descriptor.ferretDoor === undefined ? '' : `; ${descriptor.ferretDoor}`}`,
          OWNER_ONLY_CODE,
        ),
      );

    // The OWNER is the host's admin token through the local listener, never a local peer on its own (G18).
    const admin = authentication.tokenClass === 'admin';
    const onHost = arrivedOnHost(request, admin);
    if (
      !meetsMinimum(authentication.tokenClass, descriptor.minimum) ||
      (descriptor.privilegedOnly === true && !arrivedPrivileged(request, admin))
    )
      return forbidden(request, 'the presented credential may not use');

    // A WORKER ROUTE IS A WORKER'S ALONE: no admin token, ferret, warden or connector reaches it (a device is judged below,
    // once its record says what it is).
    if (descriptor.principal === 'worker' && authentication.tokenClass !== 'device') return workerOnly(request);

    // THE PROVED DEVICE, as its provider answers for it now. A device whose record is gone is undetermined (G140).
    let device: DeviceHolderStanding | undefined;
    if (authentication.tokenClass === 'device') {
      const answer = this.#device(authentication.principal);
      if (answer.kind === 'refused') return refused(UNAUTHORIZED());
      if (answer.kind === 'undetermined')
        return refused(
          errorResponse(
            403,
            `this daemon cannot say what this device may do, so it is refusing; run \`${this.deps.clientName} device list\` on the host to see it`,
            grantRefusalCode('undetermined'),
          ),
        );
      device = answer.standing;
      // THE WORKER GATE (fails closed): a worker is admitted ONLY where the route says so, and a worker route admits ONLY a
      // worker. A route that declares nothing is not a worker route, so a worker is refused there, the other
      // `unlockExempt` routes included.
      const worker = device.platform === 'worker';
      if (worker !== (descriptor.principal === 'worker'))
        return worker ? workerNotAdmitted(request) : workerOnly(request);
      // THE HELD GATE (fails closed), before the unlock, the grants and any handler.
      const held = this.#heldOff(device, descriptor, request);
      if (held !== undefined) return held;
    }
    const policy = this.deps.policy();
    const subject: StepUpSubject | undefined =
      authentication.tokenClass === 'device'
        ? {
            deviceId: authentication.principal.holder,
            appSession: authentication.principal.appSession ?? authentication.principal.session,
          }
        : undefined;
    const now = this.deps.now();
    // A test build has no passkey, so a paired device counts as unlocked (`FailClosedStepUps.skipsPasskey`).
    const unlocked =
      this.deps.stepUps.skipsPasskey || (device?.unlockedUntil !== undefined && device.unlockedUntil > now);

    // A MACHINE THAT WANTS A PERSON ON OPENING serves a device nothing until one has confirmed (G74, R253).
    // An undetermined policy asks the stricter way.
    if (
      device !== undefined &&
      !onHost &&
      descriptor.unlockExempt !== true &&
      // A worker holds no passkey and can never unlock: its own route is the one place it is served without.
      descriptor.principal !== 'worker' &&
      subject !== undefined &&
      this.#unlockRequired(policy, subject, unlocked)
    )
      return refused(
        errorResponse(
          401,
          'this machine asks you to confirm it is you with a passkey before it shows anything',
          UNLOCK_REQUIRED_CODE,
        ),
      );

    // The witness answers whether this copy of the app holds a step-up: the unlock stands in for it unless the owner
    // asked for one per act (G47, G79). The SESSION's proven device, never a header's claim.
    const stepUp = subject !== undefined && this.deps.stepUps.held(subject);
    const presentation: CapabilityPresentation = {
      ...(authentication.tokenClass === 'connector'
        ? { connector: { route: `${descriptor.method} ${descriptor.path}` } }
        : {}),
      // The CARRIER's proof, never a header's. A ferret's own token is on the host too, and is looked up only for a
      // call on the privileged local listener, so grants never govern it.
      local: onHost || authentication.tokenClass === 'ferret',
      adminToken: admin,
      actor,
      stepUp,
      freshStepUp: subject !== undefined && this.deps.stepUps.freshlyHeld(subject),
      useAsksStepUp: policy === undefined || policy.security.stepUpOnActions,
      ...(device === undefined ? {} : { deviceGrants: device.grants }),
    };

    // Even capability-free/public parity reads must pass a real fleet.use verdict before their handler runs.
    if (authentication.tokenClass === 'connector') {
      const fleet = cap('fleet', 'use');
      const decision = this.#guard.decide(fleet, presentation);
      if (!decision.allowed)
        return refused(
          errorResponse(403, this.#guard.explain(fleet, decision.refusal), grantRefusalCode(decision.refusal)),
        );
    }
    const demand = descriptor.capability;
    let governance: CallerGovernance | undefined;
    // Whether THIS admission spent the step-up it rode on (a window of `0`): its claim then still takes the proof it was
    // admitted with, which the spend left in place (`StepUpRegistry.claimFresh`, `spentAtAdmission`).
    let spentStepUp = false;
    if (demand !== undefined) {
      const decision = this.#guard.decide(demand, presentation);
      if (!decision.allowed) {
        const message = this.#guard.explain(demand, decision.refusal);
        return refused(
          decision.refusal === 'step-up-required'
            ? jsonResponse(
                {
                  error: message,
                  code: STEP_UP_REQUIRED_CODE,
                  demand: {
                    capability: demand.capability,
                    axis: demand.axis,
                    // A route that names the act its passkey is for (an import) gets the proof stamped for it on the FIRST ask.
                    ...(demand.act === undefined ? {} : { act: demand.act }),
                  },
                } as unknown as StepUpRequiredBody,
                403,
              )
            : errorResponse(403, message, grantRefusalCode(decision.refusal)),
        );
      }
      // A TEST BUILD asked no passkey for an act that would have: say so in the audit log, by name, once per act.
      if (
        this.deps.stepUps.skipsPasskey &&
        subject !== undefined &&
        demandNeedsStepUp(demand) &&
        request.method !== 'GET' &&
        request.method !== 'HEAD'
      )
        this.#passkeySkipped(authentication, demand, `${request.method} ${request.path}`);
      // A step-up the machine wants asked every time is good for this one act (G97): spent at the decision.
      if (decision.steppedUp === true && subject !== undefined) {
        this.deps.stepUps.spend(subject);
        spentStepUp = true;
      }
      // A `grantOnly` door hands its handler no grants: the call looks as it did before the door asked for the grant.
      if (demand.grantOnly !== true) governance = this.#guard.governance(presentation);
    } else if (descriptor.consultsGrants === true || authentication.tokenClass === 'connector') {
      governance = this.#guard.governance(presentation);
    }
    if (governance !== undefined) governance = { ...governance, watch: listener => this.watch(listener) };

    const remedy = this.#wardenRemedy(descriptor, authentication, request, params, actor);
    if (remedy.kind === 'refused') return refused(remedy.response);

    let claimedStepUp = false;
    const standing: CallStanding = {
      actor,
      credential: authentication,
      ...(device?.heldTo === undefined ? {} : { guest: { device: device.name ?? '' } }),
      ...(remedy.kind === 'granted' ? { wardenRemedy: remedy.grant } : {}),
      ...(governance === undefined ? {} : { governance }),
      presentation,
      spendStepUp: () => {
        if (subject !== undefined) this.deps.stepUps.spend(subject);
      },
      claimStepUp: () => {
        if (claimedStepUp || subject === undefined || !presentation.stepUp || request.signal?.aborted === true)
          return false;
        // No await between the live check and spend: two admitted handlers cannot share a single-use window.
        // A proof spent by THIS admission belongs to this request alone; a reusable window's spend is a no-op.
        if (!spentStepUp && !this.deps.stepUps.held(subject)) return false;
        this.deps.stepUps.spend(subject);
        claimedStepUp = true;
        return true;
      },
      spendFreshStepUp: () => {
        if (subject !== undefined) this.deps.stepUps.spendFresh(subject);
      },
      claimFreshStepUp: this.#claimFresh(subject, now, spentStepUp, request.signal, act =>
        this.#proofSkipped(authentication, act, `${request.method} ${request.path}`),
      ),
      claimStoredProof: this.#claimStored(subject, act =>
        this.#proofSkipped(authentication, act, `${request.method} ${request.path}`),
      ),
    };
    if (authentication.tokenClass === 'device' && governance !== undefined) {
      // A long-lived caller may lose grants, never acquire any beyond this admission's snapshot.
      const grantsAtAdmission = this.deps.policy()?.grants;
      const ceiling = grantGuard(() => grantsAtAdmission, this.deps.clientName).governance(presentation);
      const narrowing: CallerGovernance = {
        governed: governance.governed,
        watch: governance.watch,
        decide: demand => {
          const original = ceiling.decide(demand);
          if (!original.allowed) return original;
          try {
            // The credential provider is synchronous and cached. No network is performed per frame.
            const device = this.#device(authentication.principal);
            if (device.kind !== 'device' || device.standing.grants === undefined)
              return { allowed: false, refusal: 'undetermined' };
            // The act keeps the proof it was admitted with, even if admission spent a zero-minute proof.
            return this.#guard.decide(demand, { ...presentation, deviceGrants: device.standing.grants });
          } catch {
            return { allowed: false, refusal: 'undetermined' };
          }
        },
      };
      return {
        outcome: 'admitted',
        standing: { ...standing, governance: narrowing },
        actor: actOf(authentication, actor),
      };
    }
    return { outcome: 'admitted', standing, actor: actOf(authentication, actor) };
  }

  /**
   * A route's claim on the caller's fresh proof: a caller with no proved device holds none and is answered `false`.
   * The claim takes only a proof that ALREADY EXISTED when the call was admitted (`admittedAt`): a passkey proved
   * after that instant is never taken by this standing, however long its continuations outlive the request, and stays
   * where it is for the act it was given for.
   *
   * `spentAtAdmission` (a window of 0 spent the step-up this call rode on) lasts only for the admitting request: once
   * `requestEnded` aborts, a continuation claim of the same standing is asked as any other caller's, which a spent
   * window answers `false`. A request that carries no signal keeps the right for its own claims.
   *
   * `requestEnded` is the request's OWN signal. A device (the only caller with a step-up subject) arrives on a session,
   * and the kernel (`CarriedRequests`) joins the session's end with the request's own settle: the signal aborts when
   * the handler answered or failed, even while the session stays open. It is never the session's signal alone, which
   * outlives every request it carries.
   */
  #claimFresh(
    subject: StepUpSubject | undefined,
    admittedAt: Instant,
    spentAtAdmission: boolean,
    requestEnded?: AbortSignal,
    skipped: (act: string | undefined) => void = () => undefined,
  ): ClaimFreshStepUp {
    const registry = this.deps.stepUps;
    const notAfterMs = epochMs(admittedAt);
    return ((act?: StepUpAct, bound?: string, options?: { readonly minute?: boolean }): boolean => {
      if (subject === undefined) return false;
      // THE ACTS THAT RETURN A PLAINTEXT VALUE ARE NEVER SKIPPED, in any build (owner rule 2026-12-17: "Passkey is ALWAYS
      // required"): the act and its subject are checked BEFORE a bypass can accept any claim, and only a proof bound to
      // exactly this act and this staged subject, proved on this copy of the app, is taken.
      if (act !== undefined && stepUpReturnsValue(act))
        return (
          bound !== undefined &&
          bound !== '' &&
          registry.claimFresh(subject, act as Exclude<EveryCallerStepUpAct, StoredProofStepUpAct>, bound)
        );
      // A TEST BUILD asks no fresh proof either: the one witness predicate answers yes; the skip is named, once per claim.
      if (registry.skipsPasskey) {
        skipped(act as string | undefined);
        return true;
      }
      if (act !== undefined && !stepUpSkippableAtMachine(act))
        return (
          bound !== undefined &&
          bound !== '' &&
          !stepUpKeepsProof(act) &&
          registry.claimFresh(subject, act as Exclude<EveryCallerStepUpAct, StoredProofStepUpAct>, bound)
        );
      return registry.claimFresh(
        subject,
        act as MachineSkippableStepUpAct | undefined,
        bound,
        notAfterMs,
        spentAtAdmission && requestEnded?.aborted !== true,
        options?.minute === true,
      );
    }) as ClaimFreshStepUp;
  }

  /** A route's claim on the caller's KEPT proof: only a stored-proof act, with its own kind of stage. */
  #claimStored(subject: StepUpSubject | undefined, skipped: (act: string) => void = () => undefined): ClaimStoredProof {
    const registry = this.deps.stepUps;
    return ((act: StoredProofStepUpAct, stage: string, expectedChallenge: Uint8Array) => {
      if (subject === undefined || !stepUpKeepsProof(act)) return undefined;
      const parsed = STEP_UP_SUBJECTS[act as string as 'approve-sign-in-rule'].safeParse(stage);
      if (!parsed.success || !(expectedChallenge instanceof Uint8Array)) return undefined;
      if (registry.skipsPasskey) skipped(act as string);
      return registry.claimStoredProof(
        subject,
        act,
        parsed.data as StepUpSubjectOf<StoredProofStepUpAct>,
        expectedChallenge,
      );
    }) as ClaimStoredProof;
  }

  /** `step-up.skipped`: names the act, the route and the reason (`PASSKEY_SKIPPED_REASON`), never a credential. */
  #passkeySkipped(authentication: AuthenticatedCredential, demand: CapabilityDemand, route: string): void {
    try {
      this.deps.recorded?.({
        event: AUDIT_KINDS['step-up.skipped'],
        actor: auditActorOf(authentication),
        subject: `${demand.capability}.${demand.axis}`.slice(0, 160),
        outcome: 'succeeded',
        detail: { reason: PASSKEY_SKIPPED_REASON, route: route.slice(0, 160) },
      });
    } catch {
      // The audit log reports its own failures; the act is admitted either way.
    }
  }

  /** `step-up.skipped` for a FRESH or stored proof a test build took without a ceremony: names the act and the route only. */
  #proofSkipped(authentication: AuthenticatedCredential, act: string | undefined, route: string): void {
    try {
      this.deps.recorded?.({
        event: AUDIT_KINDS['step-up.skipped'],
        actor: auditActorOf(authentication),
        subject: (act ?? 'fresh-proof').slice(0, 160),
        outcome: 'succeeded',
        detail: { reason: PASSKEY_SKIPPED_REASON, route: route.slice(0, 160) },
      });
    } catch {
      // The audit log reports its own failures; the act is admitted either way.
    }
  }

  #refusedFerret(refusal: FerretTokenRefusal): void {
    try {
      this.deps.refused({
        event: AUDIT_KINDS['ferret.credential-refused'],
        actor: { kind: 'host' },
        subject: refusal.ferret,
        outcome: 'refused',
        detail: { reason: refusal.reason, route: refusal.route.slice(0, 160) },
      });
    } catch {
      // The audit log reports its own failures; a refusal is answered either way.
    }
  }

  /**
   * The ADMINISTRATOR's answer, asked last and only of a warden (today's `wardenRemedyOutcome`, verbatim in order).
   * The token class decides who is subject to this question; the header can neither promote a caller into it nor
   * excuse one out of the checks above it.
   */
  #wardenRemedy(
    route: ScopedRoute,
    authentication: Authentication,
    request: ApiRequest,
    params: RouteParameters,
    actor: ApiActor,
  ): WardenRemedyOutcome {
    if (authentication.kind !== 'authenticated' || authentication.tokenClass !== 'warden') return { kind: 'absent' };
    const capability = headerValue(request, WARDEN_CAPABILITY_HEADER)?.trim() ?? '';
    const declared = route.wardenRemedy;
    if (declared === undefined) {
      if (capability === '') return { kind: 'absent' };
      return remedyRefusal(
        `${request.method} ${request.path} declares no warden remedy, so a warden capability cannot authorize it; drop ${WARDEN_CAPABILITY_HEADER} and use a credential that may reach this route on its own`,
        'warden_remedy_undeclared',
      );
    }
    const remedy = declared.trim();
    if (remedy === '')
      return remedyRefusal(
        `${request.method} ${request.path} declares a blank warden remedy, so this daemon cannot say what a warden would be doing here and is refusing; the route must name the remedy it means`,
        'warden_remedy_invalid',
      );
    if (capability === '')
      return remedyRefusal(
        `a warden may ${remedy} here only by presenting the capability of the assignment it was given, in ${WARDEN_CAPABILITY_HEADER}`,
        'warden_capability_required',
      );
    const remedies = this.deps.remedies?.();
    if (remedies === undefined)
      return remedyRefusal(
        `this daemon was built with no warden remedy authorizer, so it cannot say whether a warden may ${remedy} here and is refusing; the route declares a remedy and the boundary serving it must be wired with one`,
        'warden_remedy_unwired',
      );
    let decision: WardenRemedyDecision | undefined;
    try {
      decision = remedies.decide({ remedy: declared, params, capability, actor });
    } catch {
      decision = undefined;
    }
    if (decision === undefined || (!decision.allowed && decision.refusal.trim() === '') || unusable(decision, remedy))
      return remedyRefusal(
        `this daemon reached no decision about whether a warden may ${remedy} here, so it is refusing; an administrator must allow this remedy for the assignment that was given`,
        'warden_remedy_undetermined',
      );
    return decision.allowed
      ? { kind: 'granted', grant: decision.grant }
      : remedyRefusal(decision.refusal.trim(), 'warden_remedy_refused');
  }
}

type WardenRemedyOutcome =
  | { readonly kind: 'absent' }
  | { readonly kind: 'granted'; readonly grant: WardenRemedyGrant }
  | { readonly kind: 'refused'; readonly response: ApiResponse };

const remedyRefusal = (message: string, code: string): WardenRemedyOutcome => ({
  kind: 'refused',
  response: errorResponse(403, message, code),
});

/** An allowance too damaged to act on: a blank field, or a remedy that disagrees with the route's. */
function unusable(decision: WardenRemedyDecision, remedy: string): boolean {
  if (!decision.allowed) return false;
  const { grant } = decision;
  return (
    grant.remedy !== remedy ||
    (grant.targetFerret as string).trim() === '' ||
    (grant.wardenId as string).trim() === '' ||
    (grant.assignmentStartedAt as string).trim() === ''
  );
}

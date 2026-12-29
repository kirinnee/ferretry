/**
 * The one seam that makes ferret limits real: the exact argv a managed pane execs.
 *
 * ON BY DEFAULT, DEGRADING LOUDLY. `limits.yaml` absent means limits ON with every number computed from
 * the machine. When the machine cannot enforce them (no user manager, not cgroup v2) the command comes
 * back unchanged and the status says why; when the OWNER wrote `enabled: true` themselves the launch
 * FAILS instead, because they asked for a guarantee and a silent unlimited ferret is the thing they
 * asked not to have. `enabled: false` is direct execution, with one thing kept: the ferret's place in the end order (`end-first.ts`),
 * which is not a limit.
 *
 * READ PER LAUNCH. The configuration in effect is asked for on every launch, so a cap the owner just
 * tightened reaches the next ferret with no restart; the launch itself prepares the fleet slice
 * (`set-property --runtime` is idempotent) so a slice another run configured differently is corrected.
 *
 * ONLY NEW LAUNCHES. A live process is never moved: a running ferret keeps the scope it started in
 * (possibly `tmux-spawn-*.scope`), and a relaunch is what brings it under the slice.
 *
 * THIS DAEMON IS EXCLUDED STRUCTURALLY — it never launches itself through this planner — and so is
 * supervision (`exemption.ts`): the facility that notices a wedged fleet is never throttled by it.
 *
 * ORDERING IS NOT THIS MODULE'S PROBLEM. Every launch already runs inside the session lifecycle's
 * serial executor.
 */
import {
  type LimitsConfig,
  type ResolvedFleetLimits,
  type ResolvedLimits,
  resolveLimits,
  voiceLimits,
} from '../protocol/limits.ts';
import type { VoicePlace } from '../../../contract/index.ts';
import { WARDEN_LABEL } from './product.ts';
import { CgroupError, failureText, runCgroupCommand } from './apply.ts';
import type { EndOrder } from './end-first.ts';
import type { EnforcementState } from './enforcement.ts';
import { launchIsExempt, resolveFleetExemption } from './exemption.ts';
import {
  ferretScopeProperties,
  fleetSliceProperties,
  type FleetUse,
  hardEdgeWaits,
  voiceSliceProperties,
} from './limits.ts';
import type { CgroupCommandPort, CgroupHostFacts, SessionSpawnFactsPort } from './ports.ts';
import type { FerretLocks } from './reaper.ts';
import type { EnforcementRuntime } from './runtime.ts';
import {
  agentScopeCommand,
  agentScopeName,
  browserScopeName,
  FLEET_SLICE,
  ferretSliceName,
  IONICE_PREFIX,
  MACOS_NICE_PREFIX,
  MACOS_PREFIX,
  GOES_ON_WITHOUT_ONE,
  probeScopeName,
  slicePropertyCommand,
  VOICE_SLICE,
} from './scope.ts';

export interface CgroupLaunchPorts {
  /** The `limits.yaml` in effect (the last good version), or its defaults. */
  readonly limits: () => Promise<LimitsConfig>;
  readonly host: CgroupHostFacts;
  readonly commands: CgroupCommandPort;
  readonly sessions: SessionSpawnFactsPort;
  readonly enforcement: EnforcementRuntime;
  /** An unguessable suffix per launch, so a relaunch cannot collide with a scope that is still deactivating. */
  readonly nonce: () => string;
  /** Overridable only so a live verification can exercise the real path against a throwaway unit. */
  readonly slice?: string;
  /** Said out loud when a ferret had to start unconfined (the daemon log). */
  readonly warn?: (message: string) => void;
  /**
   * The daemon's own user-manager names, the SAME ones its scope proof ran with. Every scope wrapper is started with
   * them (`env NAME=value systemd-run …`), whatever the pane, the tmux server or the caller's environment holds.
   */
  readonly managerEnvironment?: () => Readonly<Record<string, string>>;
  /**
   * The per-ferret lock the slice reaper also takes, and the clock that dates a launch against it (both or neither): while a
   * launch prepares a ferret's slice, that slice cannot be removed, and it is not removed in the minutes after.
   */
  readonly locks?: FerretLocks;
  readonly now?: () => number;
  /** What the fleet slice holds now, so its hard edge is never lowered under use; `undefined`: there is no such slice yet. */
  readonly fleetUse?: () => Promise<FleetUse | 'unreadable' | undefined>;
  /** Who is ended first when memory runs out: a ferret before this daemon, with limits on or off. */
  readonly endOrder?: Pick<EndOrder, 'ferret' | 'person'>;
}

/** What kind of process a launch is, so the scope it gets says so. */
export interface LaunchKind {
  /** A shell an agent opened: named apart, inside the opener's shared per-ferret allowance. */
  readonly terminal?: boolean;
}

function priorityPrefix(state: Extract<EnforcementState, { kind: 'priority' }>): readonly string[] {
  if (state.wrapper === 'taskpolicy') return MACOS_PREFIX;
  return state.wrapper === 'nice' ? MACOS_NICE_PREFIX : [];
}

/** Decides, per launch, how this agent is wrapped. */
export class CgroupLaunchPlanner {
  /** This user manager refused {@link GOES_ON_WITHOUT_ONE} by name (systemd before 253): not asked again. */
  private refusesToGoOn = false;

  constructor(private readonly ports: CgroupLaunchPorts) {}

  /**
   * The argv this pane must exec.
   *
   * THE WRAPPER IS PROVEN BEFORE IT IS HANDED OUT. A wrapped argv that fails to start would kill the pane
   * before the harness ran, with nobody to tell: the launch would look like a ferret that died at once and the
   * status would go on saying limits work. So the exact scope (or the Mac wrapper) is first started around
   * `true` with the same properties: if the manager went away since boot, or refuses a property, the failure
   * is HERE, recorded, re-probed, and the ferret starts unconfined with a loud warning — or, if the owner wrote
   * `enabled: true`, the launch fails. What remains is a manager that dies in the milliseconds between the
   * proof and the real start; the next launch's proof then says so.
   */
  async command(sessionId: string, command: readonly string[], kind: LaunchKind = {}): Promise<readonly string[]> {
    const config = await this.ports.limits();
    const resolved = resolveLimits(config, { memoryCeilingBytes: this.ports.host.memoryCeilingBytes });
    const own = await this.ports.sessions.facts(sessionId).catch(() => undefined);
    // Terminal exemptions require evidence that the trusted opener IS the Warden. An unreadable opener or
    // a lineage helper must not silently receive an unlimited shell, whichever target session holds it.
    const exempt =
      kind.terminal === true
        ? own?.label?.trim() === WARDEN_LABEL
        : launchIsExempt(await resolveFleetExemption(sessionId, this.ports.sessions));
    if (exempt) return command;
    if (!resolved.enabled) return [...(await this.endsFirst()), ...command];
    const interactive = own?.interactive === true;
    return await this.limitedCommand(sessionId, command, config, resolved, interactive, kind);
  }

  /** Both shared agent browser children share a bounded slice; the owner's own browser never uses this. */
  async browserCommand(command: readonly string[]): Promise<readonly string[]> {
    const config = await this.ports.limits();
    const resolved = resolveLimits(config, { memoryCeilingBytes: this.ports.host.memoryCeilingBytes });
    if (!resolved.enabled) return [...(await this.endsFirst()), ...command];
    return await this.limitedCommand('agent browser', command, config, resolved, false, undefined);
  }

  /**
   * Prepares the voice slice for a voice host that is about to start. The fleet's edges are written too: voice may be the first thing
   * that ever runs below them. The scope itself is the kernel's to start (`SpawnOptions.slice`): voice never holds systemd's words. It
   * throws only when the owner wrote `enabled: true` and this computer cannot keep it, as a ferret's launch does.
   */
  async voice(): Promise<VoicePlace> {
    const config = await this.ports.limits();
    const { host } = this.ports;
    const resolved = resolveLimits(config, { memoryCeilingBytes: host.memoryCeilingBytes });
    if (!resolved.enabled) return { kind: 'open', because: 'limits are switched off' };
    const open = (because: string): VoicePlace => {
      if (config.enabled === true)
        throw new CgroupError(
          'unsupported',
          `limits are switched on in limits.yaml but cannot be applied: ${because}`,
        );
      return { kind: 'open', because };
    };
    const state = await this.ports.enforcement.current();
    if (state.kind === 'priority') return { kind: 'open', because: 'this system has no hard limits' };
    if (state.kind === 'direct') return open(state.reason);
    const limits = voiceLimits(host);
    try {
      await this.prepareFleet(resolved.fleet);
      await runCgroupCommand(
        this.ports.commands,
        slicePropertyCommand(VOICE_SLICE, voiceSliceProperties(limits)),
        `could not configure ${VOICE_SLICE}`,
      );
      await this.provenScope(VOICE_SLICE, this.ports.nonce());
    } catch (error) {
      const because = failureText(error);
      // Not `recordLaunchFailure`: that line of the status is the ferrets' own, and voice may neither write it nor wipe it.
      await this.ports.enforcement.afterFailure();
      this.ports.warn?.(`starting voice without its limits: ${because}`);
      return open(because);
    }
    return { kind: 'slice', slice: VOICE_SLICE, memoryMaxBytes: limits.memoryMaxBytes, cpus: limits.cpus };
  }

  private async prepareFleet(limits: ResolvedFleetLimits): Promise<void> {
    const slice = this.ports.slice ?? FLEET_SLICE;
    const use = await this.ports.fleetUse?.().catch(() => 'unreadable' as const);
    await runCgroupCommand(
      this.ports.commands,
      slicePropertyCommand(slice, fleetSliceProperties(limits, this.ports.host, !hardEdgeWaits(limits, use))),
      `could not configure ${slice}`,
    );
  }

  /** A shell a person opened: no limit at all, only its place in the end order. */
  async personCommand(command: readonly string[]): Promise<readonly string[]> {
    return [...((await this.ports.endOrder?.person()) ?? []), ...command];
  }

  private async endsFirst(): Promise<readonly string[]> {
    return (await this.ports.endOrder?.ferret()) ?? [];
  }

  private async limitedCommand(
    sessionId: string,
    command: readonly string[],
    config: LimitsConfig,
    resolved: ResolvedLimits,
    interactive: boolean,
    kind: LaunchKind | undefined,
  ): Promise<readonly string[]> {
    const { locks, now } = this.ports;
    if (locks === undefined || now === undefined)
      return await this.prepared(sessionId, command, config, resolved, interactive, kind);
    return await locks.run(sessionId, async () => {
      locks.markLaunch(sessionId, now());
      return await this.prepared(sessionId, command, config, resolved, interactive, kind);
    });
  }

  private async prepared(
    sessionId: string,
    command: readonly string[],
    config: LimitsConfig,
    resolved: ResolvedLimits,
    interactive: boolean,
    kind: LaunchKind | undefined,
  ): Promise<readonly string[]> {
    const explicit = config.enabled === true;
    const state = await this.ports.enforcement.current();
    if (state.kind === 'priority') return await this.onMac(state, command);
    const wrap = [...(resolved.ionice && state.ionice ? IONICE_PREFIX : []), ...(await this.endsFirst())];
    if (state.kind === 'direct') {
      if (explicit)
        throw new CgroupError(
          'unsupported',
          `limits are switched on in limits.yaml but cannot be applied: ${state.reason}`,
        );
      return [...wrap, ...command];
    }
    const slice = this.ports.slice ?? FLEET_SLICE;
    const allowance = ferretSliceName(kind === undefined ? 'browser' : sessionId, slice);
    const nonce = this.ports.nonce();
    const properties = ferretScopeProperties(resolved.perFerret, this.ports.host, interactive);
    let scopeProperties: readonly string[];
    try {
      await this.prepareFleet(resolved.fleet);
      await runCgroupCommand(
        this.ports.commands,
        slicePropertyCommand(allowance, properties),
        `could not configure ${allowance}`,
      );
      scopeProperties = await this.provenScope(allowance, nonce);
    } catch (error) {
      // The manager may have gone away since boot: ask again (rate limited) so the status says so.
      const reason = failureText(error);
      this.ports.enforcement.recordLaunchFailure(reason, kind === undefined ? undefined : sessionId);
      await this.ports.enforcement.afterFailure();
      if (explicit) throw error instanceof CgroupError ? error : new CgroupError('failed', reason);
      this.ports.warn?.(`starting ${sessionId} without ferret limits: ${reason}`);
      return [...wrap, ...command];
    }
    this.ports.enforcement.recordLaunchSuccess();
    return agentScopeCommand({
      // A terminal's nonce starts with `t`: still one session's scope (the name keeps the session id) but never
      // the same unit as that session's harness.
      scope:
        kind === undefined
          ? browserScopeName(nonce)
          : agentScopeName(sessionId, kind.terminal === true ? `t${nonce}` : nonce),
      slice: allowance,
      properties: scopeProperties,
      command: [...wrap, ...command],
      ...(this.ports.managerEnvironment === undefined ? {} : { environment: this.ports.managerEnvironment() }),
    });
  }

  /**
   * Starts the throwaway scope around `true` and answers the properties the real one may carry. Only a refusal that NAMES the property
   * is a reason to try without it: any other failure is this launch's failure, as before.
   */
  private async provenScope(slice: string, nonce: string): Promise<readonly string[]> {
    const probe = async (name: string, properties: readonly string[]): Promise<readonly string[]> => {
      await runCgroupCommand(
        this.ports.commands,
        agentScopeCommand({ scope: probeScopeName(name), slice, properties, command: ['true'] }),
        `could not start a scope in ${slice}`,
      );
      return properties;
    };
    if (!this.refusesToGoOn)
      try {
        return await probe(nonce, [GOES_ON_WITHOUT_ONE]);
      } catch (error) {
        if (!failureText(error).includes('OOMPolicy')) throw error;
        this.refusesToGoOn = true;
      }
    return await probe(`${nonce}b`, []);
  }

  /**
   * macOS is best effort by design: a Mac that cannot lower priority just runs the ferret as it always did, and
   * `limits.yaml` cannot demand a guarantee there. The wrapper is proven the same way as a scope.
   */
  private async onMac(
    state: Extract<EnforcementState, { kind: 'priority' }>,
    command: readonly string[],
  ): Promise<readonly string[]> {
    const prefix = priorityPrefix(state);
    if (prefix.length === 0) return command;
    const proof = await this.ports.commands.execute([...prefix, 'true']).then(
      result => (result.code === 0 ? undefined : result.stderr.trim() || `exit ${result.code}`),
      (error: unknown) => failureText(error),
    );
    if (proof === undefined) {
      this.ports.enforcement.recordLaunchSuccess();
      return [...prefix, ...command];
    }
    this.ports.enforcement.recordLaunchFailure(proof);
    await this.ports.enforcement.afterFailure();
    this.ports.warn?.(`starting a ferret without a lower priority: ${proof}`);
    return command;
  }
}

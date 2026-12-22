import type { CapabilityDemand } from '@ferretry/kernel/contract';
import {
  CAPABILITIES,
  CAPABILITY_NAMES,
  type CapabilityGrant,
  type CapabilityGrants,
  type CapabilityName,
  type CapabilityPresentation,
  type GrantAuditEntryView,
  type GrantAuditView,
  type GrantsPatch,
  type GrantsView,
} from '../../../contract/index.ts';
import { decideCapability, type GrantEvaluation, isGovernedCaller } from '../api/capability.ts';

/**
 * The daemon-wide grant surface, `/v1/grants` and its history (today's `lib/grants/service.ts` view/patch/history,
 * copied; lead decision: Gate declares `/v1/grants*`). The decision itself is admission's (`decideCapability`); this
 * reports it and changes the document (`gate.yaml` `grants`). The wire schemas are Gate's contract (`grants.ts`).
 */

/** The bytes one read covers, newest first (G160): today's `AUDIT_WINDOW_BYTES`. */
export const GRANT_AUDIT_MAX_BYTES = 64 * 1024;

/** A refusal the grant surface raises, in a taxonomy the route turns into a status (today's `GrantFailure`). */
export type GrantFailure = 'invalid' | 'forbidden' | 'device-not-granted' | 'step-up-required' | 'unavailable';

export class GrantError extends Error {
  constructor(
    readonly failure: GrantFailure,
    message: string,
  ) {
    super(message);
    this.name = 'GrantError';
  }
}

/** Applying a patch: an axis the patch does not name keeps its value (today's `applyGrantPatch`). */
function applyGrantPatch(current: CapabilityGrants, patch: GrantsPatch): CapabilityGrants {
  const next: Record<CapabilityName, CapabilityGrant> = { ...current };
  for (const name of CAPABILITY_NAMES) {
    const change = patch[name];
    if (change === undefined) continue;
    next[name] = { use: change.use ?? current[name].use, configure: change.configure ?? current[name].configure };
  }
  return next;
}

/** One axis a save really moves: what is written, and what the history says. */
export interface GrantAxisChange {
  readonly capability: CapabilityName;
  readonly axis: 'use' | 'configure';
  readonly on: boolean;
}

/** Every axis whose value DIFFERS from the one in effect: an axis the patch names with the value it already has is not a change. */
function axisChanges(current: CapabilityGrants, next: CapabilityGrants): readonly GrantAxisChange[] {
  const changes: GrantAxisChange[] = [];
  for (const capability of CAPABILITY_NAMES)
    for (const axis of ['use', 'configure'] as const)
      if (current[capability][axis] !== next[capability][axis])
        changes.push({ capability, axis, on: next[capability][axis] });
  return changes;
}

const wordOf = (change: GrantAxisChange): string => `${change.capability}.${change.axis}=${change.on ? 'on' : 'off'}`;

interface GrantDocumentPort {
  /** The daemon-wide half in effect, or `undefined` when undetermined. */
  read(): CapabilityGrants | undefined;
  /** Which capabilities `gate.yaml` actually names (the provenance column, per capability, G155). */
  written(): readonly CapabilityName[];
  /** Saves ONLY these axes (each differs from what is in effect); the adapter puts nothing else into the file. */
  write(changes: readonly GrantAxisChange[], widening: readonly GrantAxisChange[]): Promise<void>;
}

export interface GrantHistoryPort {
  record(entry: GrantAuditEntryView): Promise<void>;
  recent(limit: number): Promise<GrantAuditView>;
}

export interface GrantServiceDeps {
  readonly document: GrantDocumentPort;
  readonly history: GrantHistoryPort;
  readonly clock: { readonly now: () => string };
  readonly clientName: string;
}

export class GrantService {
  /** One save at a time: each judges, writes and records in its own turn, on what is in effect when it starts. A failed save does not block the next. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: GrantServiceDeps) {}

  #evaluate(presentation: CapabilityPresentation): GrantEvaluation {
    const governed = isGovernedCaller(presentation);
    return {
      grants: this.deps.document.read(),
      governed,
      hostLocal: presentation.local,
      stepUp: presentation.stepUp,
      ...(presentation.useAsksStepUp === undefined ? {} : { useAsksStepUp: presentation.useAsksStepUp }),
      ...(governed && presentation.deviceGrants !== undefined ? { device: presentation.deviceGrants } : {}),
    };
  }

  /** What the UI is told, so it can explain a limit BEFORE somebody clicks (G9, G124, G151). */
  view(presentation: CapabilityPresentation): GrantsView {
    const evaluation = this.#evaluate(presentation);
    const written = this.deps.document.written();
    return {
      capabilities: CAPABILITY_NAMES.map(name => {
        const demand = (axis: 'use' | 'configure'): CapabilityDemand => ({ capability: CAPABILITIES[name], axis });
        const use = decideCapability(demand('use'), evaluation);
        const configure = decideCapability(demand('configure'), evaluation);
        return {
          capability: name,
          use: use.allowed,
          configure: configure.allowed,
          granted: evaluation.grants?.[name] ?? { use: false, configure: false },
          ...(evaluation.device === undefined || evaluation.device === null
            ? {}
            : { deviceGranted: evaluation.device[name] }),
          useRefusal: use.refusal,
          configureRefusal: configure.refusal,
          // LOCALITY decides it, and nothing else can: no caller off this host ever widens (G46).
          mayGrant: evaluation.hostLocal,
          origin: written.includes(name) ? 'config file' : 'default',
        };
      }),
      governed: evaluation.governed,
      hostLocal: evaluation.hostLocal,
      steppedUp: evaluation.stepUp,
    };
  }

  /**
   * A change to the daemon-wide grants (today's `patch`, in order). WIDENING IS A LOCAL ACT: no remote caller may
   * turn a capability on, with or without a step-up (G46, G121). The patch is all or nothing (G123), refused before
   * anything is written. A governed caller must hold `configure` on every capability it names, both halves, and a
   * live step-up (G122).
   */
  async patch(patch: GrantsPatch, presentation: CapabilityPresentation): Promise<GrantsView> {
    const operation = this.#queue.then(async () => await this.#patchNow(patch, presentation));
    this.#queue = operation.catch(() => undefined);
    return await operation;
  }

  async #patchNow(patch: GrantsPatch, presentation: CapabilityPresentation): Promise<GrantsView> {
    const current = this.deps.document.read();
    if (current === undefined)
      throw new GrantError(
        'unavailable',
        'this daemon could not read its capability grants, so it will not change them',
      );
    const evaluation = this.#evaluate(presentation);
    const next = applyGrantPatch(current, patch);
    const changes = axisChanges(current, next);
    this.#refuseRemoteTurnOn(changes, evaluation.hostLocal);
    if (evaluation.governed) {
      if (evaluation.device === null)
        throw new GrantError('forbidden', 'this device is no longer paired, so it cannot change the grants');
      for (const name of CAPABILITY_NAMES) {
        if (patch[name] === undefined) continue;
        const grant = current[name];
        if (!grant.use || !grant.configure)
          throw new GrantError(
            'forbidden',
            `the operator of this machine has not granted the UI permission to change the ${name} grant`,
          );
        const own = evaluation.device?.[name];
        if (own !== undefined && (!own.use || !own.configure))
          throw new GrantError(
            'device-not-granted',
            `this device has not been given ${name}, so it cannot change the ${name} grant for the machine`,
          );
      }
      if (!evaluation.stepUp)
        throw new GrantError(
          'step-up-required',
          'changing these grants needs a passkey confirmation from this device.',
        );
    }
    // THE RULE again, right before the write: a caller that is not at the machine writes nothing that turns an axis on.
    this.#refuseRemoteTurnOn(changes, evaluation.hostLocal);
    if (changes.length > 0) {
      // The yes covers ONLY the axes this save turns on, which only the machine itself reaches (the rule above).
      await this.deps.document.write(
        changes,
        changes.filter(change => change.on),
      );
      // AFTER the write, so a record can never claim a change that did not reach the document; it names what was really written.
      await this.deps.history.record({
        at: this.deps.clock.now() as GrantAuditEntryView['at'],
        actor: presentation.actor,
        changes: changes.map(wordOf),
      });
    }
    return this.view({ ...presentation });
  }

  /** No caller that is not at the machine turns an axis on, with or without a step-up. */
  #refuseRemoteTurnOn(changes: readonly GrantAxisChange[], hostLocal: boolean): void {
    const widened = changes.filter(change => change.on).map(change => `${change.capability}.${change.axis}`);
    if (widened.length === 0 || hostLocal) return;
    throw new GrantError(
      'forbidden',
      `${widened.join(', ')} can only be turned on from the machine itself — no remote caller may. Run \`${this.deps.clientName} daemon config set ${widened[0]?.split('.')[0] ?? 'fleet'} --${widened[0]?.split('.')[1] ?? 'use'}\` on the host.`,
    );
  }

  async history(limit: number): Promise<GrantAuditView> {
    return await this.deps.history.recent(limit);
  }
}

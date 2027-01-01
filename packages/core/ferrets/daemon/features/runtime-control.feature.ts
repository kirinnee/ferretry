import { harnessFrom } from '../lib/harnesses.ts';
import { milliseconds } from '@ferretry/std';
import {
  FerretDetailsFile,
  FerretLaunchBasisFiles,
  PERSON_ORIGIN,
  RUNTIME_START_KEY,
  RuntimeStart,
  type FerretId,
  type LaunchOrigin,
  type RuntimeModelCatalog,
} from '../../contract/index.ts';
import { SessionMoveError } from '../lib/runtime/mounts/session-move.ts';
import { SessionRuntimeError } from '../lib/session/runtime-control/types.ts';
import { parseSessionId } from '../lib/session-id.ts';
import { createSessionDirectory } from '../lib/session/directory/index.ts';
import { FerretRuntimeControl, runtimeQuarantineState } from '../lib/session/runtime-control/index.ts';
import { launchFacts } from '../lib/ferrets/launch-facts.ts';
import { archivedRecordReader } from '../lib/registry/ferret-disk.ts';
import { PickKeeper } from '../lib/session/runtime-control/pick-keeper.ts';
import { restartWords } from '../lib/session/runtime-control/restart-words.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** The CLI a quarantined session tells a human to type. */
const CLIENT_NAME = 'fy';

/**
 * Live model, effort and fast-mode control of a RUNNING ferret (`FerretsApi.runtimeControl`), which Runtimes mounts as
 * `GET /v1/ferrets/:id/runtime-models` and `POST /v1/ferrets/:id/runtime`. It serves no route itself: it adds one member
 * to the Ferrets port, over the ferret's own harness seam and its harness plugin's `runtimeSwitch`.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, hooks, registry, service, sessionStore, sessionFiles, resolveFerret, ready } = f;
  // ONE reader of a ferret's documents as every other surface reads them. It is asked for one ferret at a time, so it lists
  // nothing and projects nothing: the turn watch already folds what a ferret's transcript says into its state document.
  const directory = createSessionDirectory({
    sessions: () => sessionStore.listSessions(),
    find: id => sessionStore.findSession(id),
    readConfig: async id => await sessionStore.readConfig(id).catch(() => undefined),
    readState: async id => await sessionStore.readState(id).catch(() => undefined),
    // A view names its session's folder, and 5.0 names no state folder to any caller: the ferret's own id stands for it.
    directory: id => `sessions/${id}`,
    ended: () => true,
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
  });
  // An archived ferret is not in memory: a read of it takes its record from disk and holds nothing.
  const archivedRecord = archivedRecordReader(kernel.state, registry);
  const served = async (ferret: FerretId): Promise<RuntimeModelCatalog | undefined> => {
    const runtime = (registry.get(ferret) ?? (await archivedRecord(ferret)))?.runtime;
    if (runtime === undefined) return undefined;
    const source = hooks.provider(RuntimeStart, RUNTIME_START_KEY);
    return source === 'unavailable' ? undefined : await source.catalog?.(runtime);
  };
  const switchOf = (key: string | undefined) => {
    const found = key === undefined ? undefined : harnessFrom(hooks, key);
    return found?.runtimeSwitch?.bind(found);
  };
  const say = (what: string) => (ferret: FerretId, error: unknown) =>
    f.log.warn(what, { ferret, error: error instanceof Error ? error.message : String(error) });
  const picks = new PickKeeper({
    now: () => kernel.clock.now(),
    served,
    details: ferret => registry.detailsOf(ferret),
    launchedAt: ferret => registry.get(ferret)?.launches?.at(-1)?.at,
    writeDetails: async (ferret, details) => {
      await kernel.state.write(FerretDetailsFile, details, ferret);
      registry.putDetails(ferret, details);
    },
    rebase: async (ferret, model) => {
      const basis = await kernel.state.read(FerretLaunchBasisFiles, ferret);
      if (basis.ok && basis.value !== undefined)
        await kernel.state.write(FerretLaunchBasisFiles, { ...basis.value, model }, ferret);
    },
    updateConfig: async (ferret, change) => await sessionStore.updateConfig(parseSessionId(ferret), change),
    exclusive: async (ferret, work) => await sessionFiles.serial.run(ferret, work),
    runs: async ferret => (await launchFacts(sessionStore, ferret, each => picks.modelPickedAt(each)))?.model,
    notKept: say('an effort typed into a ferret could not be kept for its next restart'),
  });
  const control = new FerretRuntimeControl({
    resolve: async reference => {
      await ready();
      return resolveFerret(reference);
    },
    seam: async (ferret: FerretId, caller) => await service.harness(ferret, caller),
    archived: async (ferret, caller) => {
      if (registry.get(ferret) !== undefined || (await service.reading(ferret, caller)) === undefined) return undefined;
      const record = await archivedRecord(ferret);
      return record === undefined ? undefined : { build: switchOf(record.harness) };
    },
    currentHandleOf: ferret => {
      const record = registry.get(ferret);
      return record?.state === 'stopped' ? undefined : record?.handle;
    },
    runtimeSwitchOf: ferret => switchOf(registry.get(ferret)?.harness),
    view: async id => await directory.get(id),
    journal: async (id, event, data) => {
      await sessionStore.append(id, event, data);
    },
    quarantine: async (id, patch) => {
      await sessionStore.updateState(id, current => runtimeQuarantineState(current, patch));
    },
    effects: id => sessionFiles.effectLedger(id),
    // The control holds this ferret's key on the shared queue while it drives, so its stop must not wait for that key.
    stopHeld: async ferret =>
      await service.stopHeld(ferret, 'now', 'a runtime control left its picker open', { kind: 'stopped' }),
    serial: sessionFiles.serial,
    // What the runtime this ferret was started on serves: Runtimes' to say (Ferrets cannot import it), asked by the name on the
    // ferret's own record, never by anything a caller sent. No recorded runtime, or none that can say, is no account.
    served,
    directSwitchOf: ferret => {
      const key = registry.get(ferret)?.harness;
      return key === undefined ? undefined : harnessFrom(hooks, key)?.directSwitch;
    },
    recordChoice: async (ferret, change) => await picks.record(ferret, change),
    pickNotKept: say('a model or effort changed on a running ferret could not be kept for its next restart'),
    // NOT LIVE: the ferret is relaunched on its own runtime and conversation with the change, through the move onto its own
    // runtime, so the same gate refuses work that would be lost, and in the same words.
    restartOn: async (ferret, change, _requestId, caller) => {
      const moves = f.late.moves;
      const runtime = registry.get(ferret)?.runtime;
      if (moves === undefined || runtime === undefined)
        throw new SessionRuntimeError(
          'refused',
          'this ferret has no runtime recorded, so Ferretry cannot restart it with another model',
        );
      if (caller === ferret)
        throw new SessionRuntimeError(
          'refused',
          'this agent has to restart to change its model, and a ferret cannot restart itself; ask the person to change it',
        );
      const view = await directory.get(parseSessionId(ferret));
      // A change of effort alone keeps the model the ferret is on.
      const model = change.model ?? view?.config.model;
      const origin: LaunchOrigin = caller === undefined ? PERSON_ORIGIN : { kind: 'agent', ferret: caller };
      try {
        await moves.move.move(ferret, {
          agent: runtime,
          ...(model === undefined ? {} : { model }),
          ...(change.effort === undefined ? {} : { effort: change.effort }),
          retune: true,
          allowContextDowngrade: false,
          forceInflight: false,
          origin,
          movedBy: caller === undefined ? 'owner' : `session:${caller}`,
        });
      } catch (error) {
        if (!(error instanceof SessionMoveError)) throw error;
        throw new SessionRuntimeError(error.failure === 'failed' ? 'failed' : 'refused', restartWords(error, model));
      }
    },
    clock: { now: () => kernel.clock.now() },
    sleeper: { sleep: async delay => await kernel.clock.sleep(milliseconds(delay)) },
    clientName: CLIENT_NAME,
  });
  f.late.modelPickedAt = ferret => picks.modelPickedAt(ferret);
  f.late.effortSet = (ferret, set) => void picks.set(ferret, set);
  // The ferret-settings feature changes a ferret through this same control (and asks it what the harness can express).
  f.late.runtimeControl = control;
  return { port: { runtimeControl: control } };
}

export default { id: 'runtime-control', register } satisfies FerretsFeature;

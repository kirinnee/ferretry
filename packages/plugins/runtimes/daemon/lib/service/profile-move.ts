/**
 * What a runtime starts on after it moves to another profile, said before anybody presses the button. The profile picked is
 * not always the file the runtime ends on: a GENERATED one (`ferretry-claude`) follows the live model list, so the runtime is
 * saved on a real copy that holds its login's model ({@link savedProfileOf}, the same rule the files are written by).
 *
 * Pure.
 */
import { modelWords } from '../../../contract/index.ts';
import { resolveProfile } from '../account/layering.ts';
import { type DerivedAtSave, savedProfileOf } from '../account/runtimes-edits.ts';
import type { AccountModel, Credential, Runtime } from '../account/schema.ts';
import { runtimeHarness } from '../account/scope.ts';
import { displayNameOf } from '../harness-kind.ts';
import type { HarnessKind } from '../manifest.ts';
import { loginModelCatalog, type ModelCatalogSources } from '../models/catalog.ts';
import { launchModelsOf, runtimeModels } from '../models/runtime.ts';

export interface ProfileMoveFacts {
  readonly modelCatalogs?: ModelCatalogSources;
  readonly derivedProfiles?: ReadonlySet<string>;
  readonly pinnedModelOf?: DerivedAtSave['pinnedModelOf'];
}

/** The model new ferrets of `runtime` start on with the profile it names; `undefined` when its tool picks it. */
function startsOn(
  model: AccountModel,
  runtime: Runtime,
  harness: HarnessKind,
  sources: ModelCatalogSources | undefined,
): string | undefined {
  const resolved = resolveProfile({ model, profile: runtime.profile, harness });
  const credential = model.credentials[runtime.credential] as Credential;
  return runtimeModels({
    harness,
    modelSet: resolved.ok ? resolved.resolved.modelSet : undefined,
    ...(sources === undefined ? {} : loginModelCatalog(credential, harness, sources)),
  }).default;
}

/** What moving one runtime to `profile` does: the profile file it ends on, and what to say of it. */
export interface ProfileMove {
  /** The profile the runtime's file names afterwards. */
  readonly endsOn: string;
  /** Whether new ferrets start on another model than now. */
  readonly changes: boolean;
  readonly sentences: readonly string[];
}

/** `model` is the setup now, `next` the one the change leaves: the files are written from it, so where the runtime ends is judged on it. */
export function profileMove(
  model: AccountModel,
  next: AccountModel,
  name: string,
  facts: ProfileMoveFacts,
): ProfileMove {
  const before = model.runtimes[name] as Runtime;
  const after = next.runtimes[name] as Runtime;
  const { profile } = after;
  // The schema refuses a runtime whose login is not here, so both are always known.
  const harness = runtimeHarness(next, after) as HarnessKind;
  // A login that drives two tools follows its profile, so the tool can change with it.
  const was = runtimeHarness(model, before) as HarnessKind;
  const credential = model.credentials[before.credential] as Credential;
  const sources = facts.modelCatalogs;
  const copy = savedProfileOf(next, after, harness, {
    profiles: facts.derivedProfiles ?? new Set(),
    pinnedModelOf: facts.pinnedModelOf ?? (() => undefined),
  });
  const said = (tool: HarnessKind, id: string | undefined): string => {
    if (id === undefined) return `the model ${displayNameOf(tool)} picks`;
    const catalog = sources === undefined ? {} : loginModelCatalog(credential, tool, sources);
    return modelWords(id, runtimeModels({ harness: tool, modelSet: undefined, ...catalog }).models);
  };
  // A profile file of the copy's name that is there already is kept as it is, so it says the model, not the login.
  const there =
    copy !== undefined && next.profiles[copy.name] !== undefined && facts.derivedProfiles?.has(copy.name) !== true;
  const from = said(was, startsOn(model, before, was, sources));
  const to = said(
    harness,
    copy === undefined || there
      ? startsOn(next, { ...after, profile: copy?.name ?? profile }, harness, sources)
      : launchModelsOf(credential, harness, sources, copy.model).model,
  );
  const called = before.label ?? name;
  return {
    endsOn: copy?.name ?? profile,
    changes: from !== to,
    sentences: [
      from === to
        ? `New ferrets on ${called} start on ${to}, as before.`
        : `New ferrets on ${called} will start on ${to}. Now they start on ${from}.`,
      ...(copy === undefined || copy.name === profile
        ? []
        : [
            there
              ? `${called} goes to ${copy.name}, the copy of ${profile} that is already there.`
              : `${called} keeps its own copy of ${profile}, fixed to ${to}. It is called ${copy.name}.`,
          ]),
    ],
  };
}

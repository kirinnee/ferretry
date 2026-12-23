/** How the tool of a runtime is named beside its login, the same words on every page: the list, New ferret, the default, its own page. */

import {
  type RuntimeView,
  isMachineMadeRuntimeName,
  profileDisplayName,
  runtimeToolName,
} from '../../contract/index.ts';

/** The tool; with what tells it from another runtime of the same tool on the same login, or the name its owner gave it. */
export const toolTitle = (runtime: RuntimeView, runtimes: readonly RuntimeView[]): string => {
  const tool = runtimeToolName(runtime);
  if (!isMachineMadeRuntimeName(runtime) && runtime.namedByOwner === true) return `${tool} · ${runtime.name}`;
  const twins = runtimes.filter(
    other => other.credential.id === runtime.credential.id && runtimeToolName(other) === tool,
  );
  if (twins.length < 2) return tool;
  const profile = profileDisplayName(runtime.profile);
  // Two on one profile have nothing but their names to tell them apart.
  return `${tool} · ${twins.filter(other => other.profile === runtime.profile).length > 1 ? runtime.name : profile}`;
};

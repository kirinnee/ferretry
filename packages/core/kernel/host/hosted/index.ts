/**
 * `host/hosted/` — hosted processes (CORE-30, FT-3): the supervisor that starts a process in a slice, judges its hello,
 * and holds it to the crash budget. Nothing at boot starts it yet; the Tail host's own PR wires it into the composition
 * root, and until then this file is its only door. The guide is `docs/process-bus.md` ("What hosting does").
 */
export { nodeHostedSpawn } from './adapters/spawn.ts';
export { scopePlanner, type RunProbe, type ScopePlannerOptions } from './adapters/scope.ts';
export { backoffMs, counts, exitSentence, HostedBudget, type RunEnd } from './lib/budget.ts';
export { grantsFor, hostMethodsFor, type OwnerDeclaration } from './lib/grants.ts';
export { admitHello, type HelloContext, type Launched } from './lib/hello.ts';
export {
  HOSTED_KINDS,
  hostedKindFor,
  hostedKindForWord,
  kindHeartbeats,
  unsoundKind,
  type HostedKind,
} from './lib/kinds.ts';
export { planLaunch, type LaunchInput, type LaunchPlan } from './lib/launch.ts';
export { declarationOf, hostedAtBoot, type HostedAtBoot } from './lib/boot.ts';
export {
  type HostedAdapters,
  mountTails,
  type MountedTails,
  TAILS_ROOTS_ENVIRONMENT,
  TAILS_STATE_ENVIRONMENT,
} from './lib/mount.ts';
export { HostedRegistry } from './lib/registry.ts';
export { HostedSupervisor, type HostedChild, type HostedSpawn, type SupervisorOptions } from './lib/supervisor.ts';

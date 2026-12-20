import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { onboardingRoutes } from './routes/onboarding.ts';
import { mcpFirstRunRoutes } from './routes/mcp-first-run.ts';
import { scanFromInventory } from './lib/mcp-sources.ts';
import { OnboardingService } from './lib/service.ts';
import { installedHarnesses } from './lib/harnesses.ts';
import { machineIsSetUp } from './lib/set-up.ts';
import { kernelProbe } from './adapters/kernel-probe.ts';
import { HOST_DOCTOR_IDS, hostDoctor } from './lib/host-doctor.ts';
import { readHostTools } from './lib/host-tools.ts';

/**
 * Onboarding's daemon half (§2.3, §6.1). The steps are the post-build snapshot's, read on every call (the snapshot is
 * frozen only after the build); where each stands is `state/onboarding/progress.json`. There is no hook: a step's
 * live check is a route its owning plugin declares, called by the app or the CLI.
 */
export default implementDaemon(manifest, {
  build: ({ kernel, uses }) => {
    const onboarding = new OnboardingService({
      entries: () => kernel.snapshot.current().onboarding,
      setUp: () => machineIsSetUp(uses.runtimes.current()),
      harnesses: () => installedHarnesses(uses.ferrets.current()),
      state: kernel.state,
      clock: kernel.clock,
      events: kernel.events,
    });
    const probe = kernelProbe({ paths: kernel.paths, spawn: kernel.spawn, counters: kernel.selfCounters });
    return {
      routes: {
        ...onboardingRoutes(onboarding, () => readHostTools(probe)),
        ...mcpFirstRunRoutes(async () => scanFromInventory(await uses.mcp.current()?.inventory())),
      },
      // Terminals owns the tmux row; the other host tools are read here from the same rows the setup card shows.
      doctor: Object.fromEntries(HOST_DOCTOR_IDS.map(id => [id, hostDoctor(probe, id)])),
      provides: { onboarding },
    };
  },
});

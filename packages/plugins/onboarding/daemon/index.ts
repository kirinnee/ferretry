import { auditKind } from '@ferretry/core-gate/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { onboardingRoutes } from './routes/onboarding.ts';
import { scanFromInventory } from './lib/mcp-sources.ts';
import { OnboardingService } from './lib/service.ts';
import { installedHarnesses } from './lib/harnesses.ts';
import { machineIsSetUp } from './lib/set-up.ts';
import { kernelProbe } from './adapters/kernel-probe.ts';
import { HOST_DOCTOR_IDS, hostDoctor } from './lib/host-doctor.ts';
import { readHostTools } from './lib/host-tools.ts';
import { toolsSystem } from './adapters/tools-system.ts';
import { nixGear } from './adapters/nix-gear.ts';
import { lookAtNix } from './lib/nix-look.ts';
import { privilegeCache } from './lib/privilege-cache.ts';
import { ToolsInstaller } from './lib/tools-install.ts';
import { readTools } from './lib/tools-read.ts';
import { ONBOARDING_AUDIT } from '../contract/index.ts';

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
    const probe = kernelProbe({
      paths: kernel.paths,
      spawn: kernel.spawn,
      counters: kernel.selfCounters,
      fyHome: () => `${kernel.paths.home()}/.ferretry`,
    });
    const system = toolsSystem({ spawn: kernel.spawn, home: () => kernel.paths.home() });
    // Every question to sudo leaves a line in the security log (and may mail root): kept ten minutes, asked anew at a press, never during a job.
    const privilege = privilegeCache({
      ask: system.privilege,
      now: () => kernel.clock.now(),
      busy: () => installer.current()?.state === 'running',
    });
    // OPEN POINT: the kernel names no fact for the home folder (FY_HOME); until it does this is the default place.
    const fyHome = (): string => `${kernel.paths.home()}/.ferretry`;
    const gear = nixGear({
      spawn: kernel.spawn,
      fetch: kernel.fetch,
      state: kernel.state,
      platform: kernel.selfCounters.platform,
      home: () => kernel.paths.home(),
      fyHome,
      now: () => String(kernel.clock.now()),
    });
    const readNow = async () =>
      await readTools({
        probe,
        privilege: privilege.get,
        who: system.who,
        fonts: system.fonts,
        nix: async chromeMissing => ({
          look: lookAtNix(await gear.probe(chromeMissing)),
          download: await gear.downloadPath(),
        }),
      });
    const installer: ToolsInstaller = new ToolsInstaller({
      start: system.start,
      now: () => kernel.clock.now(),
      read: readNow,
      nix: {
        download: gear.download,
        switchLink: gear.switchLink,
        fontsLink: gear.fontsLink,
        note: gear.note,
        fyHome: fyHome(),
      },
      privilege: privilege.fresh,
      audit: async entry => {
        await uses.gate.current()?.audit({
          event: auditKind(ONBOARDING_AUDIT.tools),
          actor: entry.actor,
          outcome: entry.outcome,
          subject: 'tools',
          detail: entry.detail,
        });
      },
    });
    return {
      routes: onboardingRoutes(
        onboarding,
        () => readHostTools(probe),
        async () => scanFromInventory(await uses.mcp.current()?.inventory()),
        {
          // the view says until when a pause after three wrong passwords lasts (the daemon counts it)
          read: async () => {
            const view = await readNow();
            const until = installer.pausedUntil();
            return view.password === undefined || until === undefined
              ? view
              : { ...view, password: { ...view.password, pausedUntil: until } };
          },
          current: () => installer.current(),
          install: (tools, by, password, way) => installer.start(tools, by, password, way),
        },
      ),
      // Terminals owns the tmux row; the other host tools are read here from the same rows the setup card shows.
      doctor: Object.fromEntries(HOST_DOCTOR_IDS.map(id => [id, hostDoctor(probe, id)])),
      provides: { onboarding },
    };
  },
});

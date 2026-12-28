import { auditKind } from '@ferretry/core-gate/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { onboardingRoutes } from './routes/onboarding.ts';
import { scanFromInventory } from './lib/mcp-sources.ts';
import { OnboardingService } from './lib/service.ts';
import { installedHarnesses, withSignedIn } from './lib/harnesses.ts';
import { machineIsSetUp } from './lib/set-up.ts';
import { kernelProbe } from './adapters/kernel-probe.ts';
import { HOST_DOCTOR_IDS, hostDoctor } from './lib/host-doctor.ts';
import { readHostTools } from './lib/host-tools.ts';
import { toolsSystem } from './adapters/tools-system.ts';
import { nixGear } from './adapters/nix-gear.ts';
import { lookAtNix } from './lib/nix-look.ts';
import { privilegeCache } from './lib/privilege-cache.ts';
import { ToolsInstaller } from './lib/tools-install.ts';
import { readTools, type ToolsEnvironment } from './lib/tools-read.ts';
import { addDuration, type Instant, minutes } from '@ferretry/std';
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
      harnesses: () => withSignedIn(installedHarnesses(uses.ferrets.current()), uses.ferrets.current(), kernel.clock),
      state: kernel.state,
      clock: kernel.clock,
      events: kernel.events,
    });
    // The tunnel's program is Connections' alone to find and to load; this plugin holds the press, the right and the job.
    const tunnel = async () => await uses.tunnelProgram.current()?.read();
    const gear = nixGear({
      spawn: kernel.spawn,
      paths: kernel.paths,
      fetch: kernel.fetch,
      state: kernel.state,
      platform: kernel.selfCounters.platform,
      home: () => kernel.paths.home(),
      now: () => String(kernel.clock.now()),
    });
    const probe = kernelProbe({
      paths: kernel.paths,
      spawn: kernel.spawn,
      counters: kernel.selfCounters,
      dataHome: gear.dataHome,
      tunnel,
    });
    const system = toolsSystem({ spawn: kernel.spawn, home: () => kernel.paths.home() });
    // Every question to sudo leaves a line in the security log (and may mail root): kept ten minutes, asked anew at a press, never during a job.
    const privilege = privilegeCache({
      ask: system.privilege,
      now: () => kernel.clock.now(),
      busy: () => installer.current()?.state === 'running',
    });
    let lastNix:
      | { readonly value: Awaited<ReturnType<NonNullable<ToolsEnvironment['nix']>>>; readonly until: Instant }
      | undefined;
    const readNow = async () =>
      await readTools({
        probe,
        privilege: privilege.get,
        who: system.who,
        fonts: system.fonts,
        tunnel,
        // While a job runs the page reads once a second: Nix is not asked again then, the last answer (at most a minute old) stands.
        nix: async chromeMissing => {
          const running = installer.current()?.state === 'running';
          if (running && lastNix !== undefined && kernel.clock.now() < lastNix.until) return lastNix.value;
          const value = {
            look: lookAtNix(await gear.probe(chromeMissing)),
            download: await gear.target(),
            home: await gear.dataHome(),
            elsewhere: (await gear.dataHome()) === undefined,
          };
          lastNix = { value, until: addDuration(kernel.clock.now(), minutes(1)) };
          return value;
        },
      });
    const installer: ToolsInstaller = new ToolsInstaller({
      start: system.start,
      load: async id => (id === 'cloudflared' ? await uses.tunnelProgram.current()?.install() : undefined),
      now: () => kernel.clock.now(),
      read: readNow,
      nix: {
        download: gear.download,
        switchLink: gear.switchLink,
        fontsLink: gear.fontsLink,
        note: gear.note,
        choose: gear.choose,
        folderOk: gear.folderOk,
        dataHome: gear.dataHome,
        cleanup: gear.cleanup,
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
          install: (tools, by, password, way, step) => installer.start(tools, by, password, way, step),
        },
      ),
      // Terminals owns the tmux row; the other host tools are read here from the same rows the setup card shows.
      doctor: Object.fromEntries(HOST_DOCTOR_IDS.map(id => [id, hostDoctor(probe, id)])),
      provides: { onboarding },
    };
  },
});

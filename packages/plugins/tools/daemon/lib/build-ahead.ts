import { projectFlakes } from '../../contract/index.ts';
import type { InstallFiles, PackageFiles, ToolPrograms } from './ports.ts';

export interface BuildAheadDeps {
  readonly installs: Pick<InstallFiles, 'all'>;
  readonly packages: Pick<PackageFiles, 'read'>;
  readonly programs: Pick<ToolPrograms, 'prepare'>;
  /** The daemon's log: names only. */
  readonly warn: (line: string) => void;
}

/**
 * Starts the build of every flake a project has installed (design, "Build ahead"): at boot for the installs that exist, and again
 * whenever an install file changes, so a first run finds its program built instead of waiting on a build inside its request. It never
 * waits for one: `prepare` only starts it, and starts at most one per locked flake however many installs or projects name it.
 */
export async function buildAhead(deps: BuildAheadDeps): Promise<void> {
  const installed = [...deps.installs.all().values()].flatMap(file =>
    Object.entries(file.tools).filter(([, entry]) => Object.keys(entry.installs).length > 0),
  );
  for (const tool of new Set(installed.map(([tool]) => tool))) {
    try {
      const found = await deps.packages.read(tool);
      if (found === undefined) continue;
      // Each project's own flake, and the one an undo would go back to. `prepare` builds one flake once.
      const flakes = installed
        .filter(([name]) => name === tool)
        .flatMap(([, entry]) => {
          const { current, before } = projectFlakes(found.package, entry);
          return before === undefined ? [current] : [current, before];
        });
      // Projects that run the same flake start it once.
      for (const flake of new Map(flakes.map(one => [`${one.ref}\0${one.lock}`, one])).values())
        deps.programs.prepare(flake);
    } catch {
      deps.warn(`Tools: could not read ${tool} to build it ahead`);
    }
  }
}

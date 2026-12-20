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
  const tools = new Set<string>();
  for (const file of deps.installs.all().values())
    for (const [tool, entry] of Object.entries(file.tools)) if (Object.keys(entry.installs).length > 0) tools.add(tool);
  for (const tool of tools) {
    try {
      const found = await deps.packages.read(tool);
      if (found !== undefined) deps.programs.prepare(found.package.flake);
    } catch {
      deps.warn(`Tools: could not read ${tool} to build it ahead`);
    }
  }
}

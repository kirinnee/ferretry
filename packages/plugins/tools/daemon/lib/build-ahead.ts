import { binOf, projectFlakes } from '../../contract/index.ts';
import type { InstallFiles, PackageFiles, ToolFlake, ToolPrograms } from './ports.ts';

export interface BuildAheadDeps {
  readonly installs: Pick<InstallFiles, 'all'>;
  readonly packages: Pick<PackageFiles, 'read'>;
  readonly programs: Pick<ToolPrograms, 'prepare'>;
  /** Lets go of the kept programs no project asks for or can undo to. */
  readonly sweep?: (wanted: readonly ToolFlake[]) => Promise<void>;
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
  const wanted: ToolFlake[] = [];
  // A package that cannot be read says nothing about what its programs are for, so then nothing is let go.
  let whole = true;
  const prepared = new Set<string>();
  for (const [tool, entry] of installed) {
    try {
      const found = await deps.packages.read(tool, entry.packageRevision);
      if (found === undefined) {
        whole = false;
        continue;
      }
      // Each project's own flake, and the one an undo would go back to. `prepare` builds one flake once.
      const { current, before } = projectFlakes(found.package, entry);
      const flakes = before === undefined ? [current] : [current, before];
      // Projects that run the same flake start it once.
      for (const flake of flakes) {
        const key = `${flake.ref}\0${flake.lock}\0${binOf(found.package)}`;
        if (prepared.has(key)) continue;
        prepared.add(key);
        wanted.push(flake);
        deps.programs.prepare(flake, binOf(found.package));
      }
    } catch {
      whole = false;
      deps.warn(`Tools: could not read ${tool} to build it ahead`);
    }
  }
  if (whole) await deps.sweep?.(wanted);
}

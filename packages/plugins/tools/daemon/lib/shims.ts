import { binOf, isRunner, type ToolPackage } from '../../contract/index.ts';

/** One wrapper on a ferret's path: a file named after the tool's program that hands its arguments to `fy tool run`. */
export interface ToolWrapper {
  readonly name: string;
  readonly tool: string;
}

/** `fy`'s own names are never shadowed. */
const OWN = new Set(['fy', 'fyd']);

/**
 * The wrappers a project's ferret gets: one per tool installed, named after the tool's program. A shell or language runner is
 * never wrapped (it would shadow the real `bash` or `python` for the ferret and a runner is refused secrets anyway), nor is one of
 * `fy`'s own names; two tools naming one program keep the first (by tool name), so a wrapper is never ambiguous.
 */
export function wrappersFor(packages: readonly Pick<ToolPackage, 'name' | 'bin'>[]): readonly ToolWrapper[] {
  const taken = new Set<string>();
  const wrappers: ToolWrapper[] = [];
  for (const pkg of packages.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const name = binOf(pkg);
    if (isRunner(name) || OWN.has(name) || taken.has(name)) continue;
    taken.add(name);
    wrappers.push({ name, tool: pkg.name });
  }
  return wrappers;
}

/** The wrapper's text. Both words are plain names (`ToolNameSchema`, the package's `bin`), so nothing needs quoting. */
export const wrapperText = (wrapper: ToolWrapper): string => `#!/bin/sh\nexec fy tool run ${wrapper.tool} -- "$@"\n`;

/** What a ferret is told about the wrappers (the skill part says how to use each tool). */
export const wrapperInstruction = (wrappers: readonly ToolWrapper[]): string =>
  `${wrappers.map(wrapper => `\`${wrapper.name}\``).join(', ')} here ${wrappers.length === 1 ? 'is' : 'are'} Ferretry's: the command asks the daemon to run the tool with this project's secrets in that one process, so no token is ever in your shell. \`fy tool run <tool>[:<install>] -- <args>\` picks an install; \`fy tool use\` changes the default.`;

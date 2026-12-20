import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { entryList } from './entry-lines.ts';
import { ident, importPath } from './folder-registry.ts';
import type { Workspace } from './workspace.ts';

/**
 * `packages/core/kernel/src/generated/hosted.ts`: what a hosted process (`fyd tails`, `fyd work`) loads. A package that owns a
 * hosted program writes `tail/hosted.ts` (its default export is the program's factory); a plugin's tail half is `tail/index.ts`
 * (every export that says `half: 'tail'`); the reader of the hosted relay directory a Tail host linking from another machine
 * uses is `tail/link-relay.ts` (its export `linkRelayDirectory`). What runs ferrets on a linked machine is `tail/launch.ts`
 * (a harness's export `linkedLaunch`) and `tail/runner.ts` (the export `linkedPanes`). All are listed here in start order, so the kernel imports no
 * package by hand and only a hosted word ever loads this file.
 */
export function hostedRegistry(ws: Workspace, order: readonly string[], out: string, header: string): string {
  const programs: { readonly name: string; readonly line: string }[] = [];
  const halves: { readonly name: string; readonly line: string }[] = [];
  const relays: { readonly name: string; readonly line: string }[] = [];
  const launches: { readonly name: string; readonly line: string }[] = [];
  const panes: { readonly name: string; readonly line: string }[] = [];
  /** A package's file that exports one named thing for a linked machine. */
  const exported = (dir: string, file: string, from: string, id: string, into: typeof launches): void => {
    const path = join(dir, 'tail', file);
    if (!existsSync(path)) return;
    const name = ident(from, id);
    into.push({ name, line: `import { ${from} as ${name} } from '${importPath(out, path)}';` });
  };
  const words = new Map<string, string>();
  for (const id of order) {
    const pkg = ws.byId(id);
    if (pkg === undefined) continue;
    const program = join(pkg.dir, 'tail', 'hosted.ts');
    if (existsSync(program)) {
      // The word is the program's name on the command line (`fyd tails`): two programs with one word could not both be started.
      const word = /\bword:\s*(['"`])([^'"`]+)\1/u.exec(readFileSync(program, 'utf8'))?.[2];
      if (word !== undefined) {
        const taken = words.get(word);
        if (taken !== undefined)
          throw new Error(
            `two packages name the hosted program word "${word}": ${taken} and ${id}; a word names one program`,
          );
        words.set(word, id);
      }
      const name = ident('hosted', id);
      programs.push({ name, line: `import ${name} from '${importPath(out, program)}';` });
    }
    const half = join(pkg.dir, 'tail', 'index.ts');
    if (existsSync(half)) {
      const name = ident('tail', id);
      halves.push({ name, line: `import * as ${name} from '${importPath(out, half)}';` });
    }
    exported(pkg.dir, 'launch.ts', 'linkedLaunch', id, launches);
    exported(pkg.dir, 'runner.ts', 'linkedPanes', id, panes);
    const relay = join(pkg.dir, 'tail', 'link-relay.ts');
    if (existsSync(relay)) {
      const name = ident('linkRelay', id);
      relays.push({ name, line: `import { linkRelayDirectory as ${name} } from '${importPath(out, relay)}';` });
    }
  }
  // `tail.joins` names ANOTHER package's hosted word: a word nobody declares, or one the package would own itself, is a typo
  // or a mistake caught here, never at run time.
  for (const id of order) {
    const manifestPath = ws.byId(id)?.manifestPath;
    if (manifestPath === undefined || !existsSync(manifestPath)) continue;
    const joins = /\bjoins:\s*(['"`])([^'"`]+)\1/u.exec(readFileSync(manifestPath, 'utf8'))?.[2];
    if (joins === undefined) continue;
    if (words.get(joins) === id)
      throw new Error(
        `${id} joins the hosted word "${joins}" but owns it; a plugin joins a process another plugin owns`,
      );
    if (!words.has(joins))
      throw new Error(
        `${id} joins the hosted word "${joins}", which no package declares (a typo?); known words: ${[...words.keys()].join(', ') || 'none'}`,
      );
  }
  const sdk = ws.byId('kernel');
  const contract = sdk === undefined ? undefined : join(sdk.dir, 'contract');
  return [
    header,
    contract === undefined
      ? ''
      : `import type { HostedProgramFactory } from '${importPath(out, join(contract, 'bus', 'index.ts'))}';`,
    contract === undefined
      ? ''
      : `import type { TailImplementation } from '${importPath(out, join(contract, 'kernel.ts'))}';`,
    contract === undefined
      ? ''
      : `import type { LinkedLaunchHalf, LinkedPanesFactory, LinkRelayDirectoryFactory } from '${importPath(out, join(contract, 'host-link.ts'))}';`,
    ...programs.map(item => item.line),
    ...halves.map(item => item.line),
    ...relays.map(item => item.line),
    ...launches.map(item => item.line),
    ...panes.map(item => item.line),
    '',
    "/** Every harness's way to build a launch on a linked machine. */",
    ...entryList(
      'export const linkedLaunches: readonly LinkedLaunchHalf[] = [',
      launches.map(item => item.name),
      '];',
    ),
    '',
    '/** The tmux runner of a linked machine (at most one is used). */',
    ...entryList(
      'export const linkedPanes: readonly LinkedPanesFactory[] = [',
      panes.map(item => item.name),
      '];',
    ),
    '',
    "/** Every package's reader of the hosted relay directory, for a host linking from another machine. */",
    ...entryList(
      'export const linkRelayDirectories: readonly LinkRelayDirectoryFactory[] = [',
      relays.map(item => item.name),
      '];',
    ),
    '',
    "/** Every package's hosted program, in start order. */",
    ...entryList(
      'export const hostedPrograms: readonly HostedProgramFactory[] = [',
      programs.map(item => item.name),
      '];',
    ),
    '',
    '/** The modules of every plugin tail half, in start order. */',
    ...entryList(
      'const tailModules: readonly Readonly<Record<string, unknown>>[] = [',
      halves.map(item => item.name),
      '];',
    ),
    '',
    "/** Every export that says it is a `tail` half: the Tail host composes the plugins' translators from these. */",
    'export const tailHalves: readonly TailImplementation[] = tailModules.flatMap(module =>',
    '  Object.values(module).filter(',
    "    (value): value is TailImplementation => typeof value === 'object' && value !== null && (value as { half?: unknown }).half === 'tail',",
    '  ),',
    ');',
    '',
  ].join('\n');
}

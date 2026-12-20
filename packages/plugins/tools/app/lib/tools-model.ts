/** The Tools tab's pure part: what a project has, what it can ask for, which ferret asks, and the words that ask. */
import {
  expiryWords,
  type PackageEntry,
  type ToolInstallRow,
  type ToolListAnswer,
  ToolNameSchema,
  type ToolPackageSummary,
} from '../../contract/index.ts';
import type { ToolsFerret, ToolsProject } from './tools-api.ts';

export interface ProjectTool {
  readonly tool: ToolPackageSummary;
  readonly installs: readonly ToolInstallRow[];
}

/** The tools of one project (with their installs), and the ones on this machine it could have. */
export function toolsOfProject(
  answer: ToolListAnswer,
  project: string,
): { readonly installed: readonly ProjectTool[]; readonly available: readonly ToolPackageSummary[] } {
  const installed: ProjectTool[] = [];
  const available: ToolPackageSummary[] = [];
  for (const tool of answer.packages) {
    const installs = answer.installs.filter(row => row.project.id === project && row.tool === tool.name);
    if (installs.length > 0) installed.push({ tool, installs });
    // A package only a held edit names cannot be added yet, so it cannot be asked for.
    else if (!tool.pending) available.push(tool);
  }
  return { installed, available };
}

const inside = (folder: string, root: string): boolean =>
  folder === root || folder.startsWith(root.endsWith('/') ? root : `${root}/`);

/** The running ferrets whose folder belongs to this project (the deepest registered folder wins), most recently active first. */
export function ferretsOfProject(
  ferrets: readonly ToolsFerret[],
  project: ToolsProject,
  projects: readonly ToolsProject[],
): readonly ToolsFerret[] {
  return ferrets
    .filter(ferret => {
      if (ferret.state === 'stopped') return false;
      const owners = projects.filter(candidate => inside(ferret.folder, candidate.path));
      const deepest = owners.toSorted((a, b) => b.path.length - a.path.length)[0];
      return deepest?.id === project.id;
    })
    .toSorted((a, b) => (Date.parse(b.stateAt ?? '') || 0) - (Date.parse(a.stateAt ?? '') || 0));
}

export const ferretName = (ferret: ToolsFerret): string =>
  ferret.name === undefined || ferret.name === '' ? ferret.id : ferret.name;

/** A Nix attribute as it may be written into a message: plain characters only. Outside text never gets in. */
const ATTRIBUTE = /^[A-Za-z0-9_][A-Za-z0-9._+-]{0,199}$/u;

/** What can be asked for: a tool already added on this machine, or a package from the Nix list that is not one yet. */
export type Ask = { readonly kind: 'add'; readonly name: string } | { readonly kind: 'set-up'; readonly name: string };

/** The ask for a Nix result: the added tool it already is, else setting one up. `undefined` for a name that cannot be written safely. */
export function askForEntry(entry: PackageEntry, packages: readonly ToolPackageSummary[]): Ask | undefined {
  if (!ATTRIBUTE.test(entry.attr)) return undefined;
  const added = packages.find(tool => tool.name === entry.attr || tool.flake.ref === `nixpkgs#${entry.attr}`);
  return added === undefined ? { kind: 'set-up', name: entry.attr } : { kind: 'add', name: added.name };
}

/**
 * The message a ferret gets: fixed words and one checked name. Never a description, a title or anything else read from the
 * Nix list or a package, because a ferret acts on what it is told.
 */
export function askMessage(ask: Ask): string | undefined {
  if (ask.kind === 'add')
    return ToolNameSchema.safeParse(ask.name).success
      ? `I want the tool ${ask.name} in this project. Ask me for it with: fy tool need ${ask.name} --why "asked for on the Tools page" — do not install anything yourself.`
      : undefined;
  return ATTRIBUTE.test(ask.name)
    ? `I want a Ferretry tool for the Nix package nixpkgs#${ask.name} in this project. Write its package folder (tool.yaml and a short SKILL.md), then tell me the folder so I can add it with fy tool add. Do not install anything yourself.`
    : undefined;
}

export const buttonWords = (ask: Ask, ferret: string): string =>
  ask.kind === 'add' ? `Ask ${ferret} to add ${ask.name}` : `Ask ${ferret} to set up ${ask.name}`;

/** How a tool's installs stand, as one badge. */
export function installsState(installs: readonly ToolInstallRow[]): {
  readonly tone: 'ok' | 'warn';
  readonly words: string;
} {
  if (installs.some(row => row.signIn === 'needed')) return { tone: 'warn', words: 'Needs sign-in' };
  if (installs.some(row => row.signIn === 'skipped')) return { tone: 'warn', words: 'Sign-in skipped' };
  return { tone: 'ok', words: 'Ready' };
}

/** What a ferret gets from a tool, as short lines. */
export function toolFacts(tool: ToolPackageSummary): readonly string[] {
  return [
    ...(tool.secrets.length === 0 ? [] : [`Uses secrets: ${tool.secrets.map(secret => secret.name).join(', ')}`]),
    tool.setup.kind === 'none' ? 'No sign-in' : 'You sign in once',
    tool.expiry === 'never' ? 'Sign-in never expires' : `Sign-in lasts: ${expiryWords(tool.expiry)}`,
  ];
}

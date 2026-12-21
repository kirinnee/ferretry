/** The Tools tab's pure part: what a project has, what it can ask for, which ferret asks, and the words that ask. */
import { projectOwningFolder } from '@ferretry/plugin-projects/contract';
import {
  expiryWords,
  type PackageEntry,
  type ToolInstallRow,
  type ToolListAnswer,
  ToolNameSchema,
  type ToolApproval,
  type ToolNeedRow,
  type ToolPackageSummary,
  type ToolUpdateRow,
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

/**
 * The running ferrets whose folder belongs to this project, most recently active first. Filed by the resolver Projects
 * publishes, called as the daemon's Tools calls it (no Git), so the page and the request it leads to name the same project.
 */
export function ferretsOfProject(
  ferrets: readonly ToolsFerret[],
  project: ToolsProject,
  projects: readonly ToolsProject[],
): readonly ToolsFerret[] {
  return ferrets
    .filter(ferret => {
      if (ferret.state === 'stopped' || ferret.folder === undefined) return false;
      return projectOwningFolder(projects, ferret.folder, undefined)?.id === project.id;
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
    ...(tool.setup.kind === 'none'
      ? ['No sign-in']
      : [tool.expiry === 'never' ? 'Sign in once' : `Sign in again ${expiryWords(tool.expiry)}`]),
  ];
}

/** What the person just pressed on an update row, and where it got to. */
export interface UpdateAct {
  /** `looking`: the exact new program is being found. `confirm`: it is shown, and waits for the person's yes. */
  readonly state: 'looking' | 'confirm' | 'going' | 'held' | 'failed';
  readonly kind: 'update' | 'undo';
  /** The daemon's sentence, when it held the change or refused it. */
  readonly words?: string;
  /** What `confirm` shows, and an approval sends. */
  readonly offer?: ToolApproval;
}

export interface UpdateView {
  readonly badge: { readonly tone: 'ok' | 'warn' | 'err' | 'pend'; readonly words: string };
  readonly lines: readonly string[];
  readonly update: boolean;
  readonly retry: boolean;
  readonly undo: boolean;
}

/** One update row in words: where the tool stands and what can be pressed. A press shows at once. */
export function updateView(row: ToolUpdateRow, act?: UpdateAct): UpdateView {
  const now = row.version ?? 'the current version';
  const was = row.undo?.version ?? 'the version before';
  const none = { update: false, retry: false, undo: false };
  if (act?.state === 'looking')
    return {
      ...none,
      badge: { tone: 'pend', words: 'Looking up…' },
      lines: ['Finding the exact new program. The first time this can take a minute.'],
    };
  if (act?.state === 'confirm' && act.offer !== undefined)
    return {
      ...none,
      badge: { tone: 'warn', words: 'Check and approve' },
      lines: [
        `${act.offer.from.version ?? now} → ${act.offer.to.version ?? 'a newer version'}`,
        'Only the program changes. Secrets and sign-in stay.',
      ],
    };
  if (act?.state === 'going')
    return {
      ...none,
      badge: { tone: 'pend', words: act.kind === 'update' ? 'Updating…' : 'Undoing…' },
      lines: [
        act.kind === 'undo' ? `Going back to ${was}.` : `Fetching ${row.next?.version ?? now}. This can take a minute.`,
      ],
    };
  const view = standing(row, now, was);
  if (act?.state === 'held')
    return { ...none, badge: { tone: 'warn', words: 'Waiting for you' }, lines: [act.words ?? 'Confirm this change.'] };
  return act?.state === 'failed'
    ? { ...view, lines: [...view.lines, `That did not work: ${act.words ?? 'no reason was given'}`] }
    : view;
}

function standing(row: ToolUpdateRow, now: string, was: string): UpdateView {
  // What runs while the wanted program is not built: only what the daemon says can run.
  const meanwhile = row.runs === undefined ? undefined : (row.runs.version ?? was);
  const update = row.next !== undefined;
  const undo = row.undo !== undefined;
  const newer = row.next === undefined ? [] : [`${row.next.version} is in the Nix list.`];
  if (row.build?.state === 'failed')
    return {
      badge: { tone: 'err', words: 'Did not build' },
      lines: [
        meanwhile === undefined
          ? `${now} did not build. Nothing built before can run.`
          : `${now} did not build. ${meanwhile} still runs.`,
        `${row.build.sentence.charAt(0).toUpperCase()}${row.build.sentence.slice(1)}`,
        ...newer,
      ],
      update,
      retry: true,
      undo,
    };
  if (row.build?.state === 'building')
    return {
      badge: { tone: 'pend', words: 'Building' },
      lines: [
        meanwhile === undefined
          ? `${now} is building. Nothing runs until it is ready.`
          : `${now} is building. ${meanwhile} runs until it is ready.`,
        ...newer,
      ],
      update,
      retry: false,
      undo,
    };
  if (row.next !== undefined)
    return {
      badge: { tone: 'pend', words: 'Update available' },
      lines: [
        `${now} → ${row.next.version}`,
        'Only the program changes. Secrets and sign-in stay.',
        ...(undo ? [`Undo goes back to ${was}.`] : []),
      ],
      update: true,
      retry: false,
      undo,
    };
  return {
    badge: { tone: 'ok', words: 'Updated' },
    lines: [`Now ${now}, was ${was}.`],
    update: false,
    retry: false,
    undo,
  };
}

/**
 * The sent messages whose answer has not shown up yet. One leaves when the request it asked for is open (the row is the
 * request's from then on) or the project has the tool: after that, yes or no, the person can ask again.
 */
export function unseenAsks<Sent extends { readonly project: string; readonly ask: Ask }>(
  sent: readonly Sent[],
  needs: readonly ToolNeedRow[],
  tools: ToolListAnswer,
): readonly Sent[] {
  return sent.filter(({ project, ask }) => {
    const names = new Set([
      ask.name,
      ...tools.packages.filter(tool => tool.flake.ref === `nixpkgs#${ask.name}`).map(tool => tool.name),
    ]);
    return (
      !needs.some(need => need.project.id === project && names.has(need.tool)) &&
      !tools.installs.some(row => row.project.id === project && names.has(row.tool))
    );
  });
}

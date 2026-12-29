/**
 * WHAT AUTO ANSWERS TO ONE QUESTION of a Ferretry agent. The agent has looked at the call and says beside its question what it found
 * (`AutoMetaSchema`); here that word becomes a yes or the sentence a person reads. The daemon adds the one thing the agent cannot know: whether
 * another ferret works in a folder the call changes. What is missing, malformed or cannot be looked up asks.
 */
import type { AutoSays, ChatYes } from '@ferretry/plugin-acp/contract';
import { AUTO_NOT_LOOKED, AUTO_RULES, AUTO_SENDS_BACK, AutoMetaSchema, readMeta } from '../../contract/index.ts';

export type AutoAnswer = AutoSays;

/** Another ferret that is running now, and the folder it works in. */
interface Neighbour {
  readonly folder: string;
}

export interface AutoAnswerPorts {
  /** The ferrets running now but this one and its own helpers. */
  readonly neighbours: (ferret: string) => Promise<readonly Neighbour[]>;
  /** A folder's real path, `undefined` when it is not there. */
  readonly realFolder: (path: string) => Promise<string | undefined>;
  /** Whether a worktree or a repository begins in this folder. */
  readonly beginsRepository: (folder: string) => Promise<boolean>;
  /** Which project it is that begins in this folder, by the daemon's own look; `undefined` when it cannot be told. */
  readonly project: (folder: string) => Promise<ChatYes | undefined>;
}

const parentOf = (folder: string): string => folder.slice(0, Math.max(1, folder.lastIndexOf('/')));

/** Whether `folder` belongs to the worktree `worktree` itself, not to one that lies inside it. */
async function worksIn(folder: string, worktree: string, ports: AutoAnswerPorts): Promise<boolean> {
  if (folder !== worktree && !folder.startsWith(`${worktree}/`)) return false;
  for (let at = folder; at !== worktree; at = parentOf(at)) if (await ports.beginsRepository(at)) return false;
  return true;
}

async function besideOthers(ferret: string, worktrees: readonly string[], ports: AutoAnswerPorts): Promise<AutoAnswer> {
  try {
    for (const { folder } of await ports.neighbours(ferret)) {
      const real = await ports.realFolder(folder);
      if (real === undefined) continue;
      for (const worktree of worktrees)
        if (await worksIn(real, worktree, ports)) return { asks: AUTO_RULES['others-work'] };
    }
    return { goes: true };
  } catch {
    return { asks: AUTO_RULES['others-work'] };
  }
}

/** The agent only names the folder; whether a longer yes can be given for it, and for which project, is the daemon's own look. */
async function asksIn(asks: string, folder: string, ports: AutoAnswerPorts): Promise<AutoAnswer> {
  const chat = await ports.project(folder).catch(() => undefined);
  return chat === undefined ? { asks } : { asks, chat };
}

/** At once when the agent's word is enough (the usual case), so nothing can come between a question and its answer. */
export function autoAnswer(
  ferret: string,
  toolCall: Readonly<Record<string, unknown>>,
  ports: AutoAnswerPorts,
): AutoAnswer | Promise<AutoAnswer> {
  const said = readMeta(toolCall._meta, AutoMetaSchema)?.auto;
  if (said === undefined) return { asks: AUTO_NOT_LOOKED };
  if ('asks' in said && said.asks === AUTO_SENDS_BACK) return { refuses: AUTO_RULES[said.asks] };
  if ('asks' in said)
    return said.only === undefined || said.asks !== 'write-outside'
      ? { asks: AUTO_RULES[said.asks] }
      : asksIn(AUTO_RULES[said.asks], said.only, ports);
  return said.folders.length === 0 ? { goes: true } : besideOthers(ferret, said.folders, ports);
}

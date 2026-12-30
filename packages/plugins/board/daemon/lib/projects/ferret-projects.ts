/**
 * THE FERRET → BOARD SEAM: resolve a board when a ferret starts, and read it back for a ferret that was not stamped
 * (the stamp is written once at start and never again; an unstamped ferret is resolved from its folder and parent
 * chain each time it is asked).
 */
import { type BoardProjectId, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import { resolveFerretProject } from './project-resolution.ts';
import type { ProjectRegistry } from './ports.ts';

/** The parts of a ferret's record the resolver reads. */
export interface FerretProjectFacts {
  readonly folder: string;
  readonly parent?: string;
  readonly projectId?: BoardProjectId;
}

export interface FerretProjectFactSource {
  /** The facts, or `null` for a ferret this daemon does not know. */
  read(ferretId: string): Promise<FerretProjectFacts | null>;
}

export interface RepositoryProbe {
  /** The git common directory containing `folder`, or `null` outside a repository. Rejects only from a probe that must be sure, and then the ferret's project is not known. */
  commonDirectory(folder: string): Promise<string | null>;
}

/** A chain longer than this is a loop or an accident; the board then falls back to the folder alone. */
export const MAX_PARENT_CHAIN = 16;
/** How many ferrets are resolved side by side (each may run Git the first time its folder is seen). */
const AT_ONCE = 8;

export class FerretProjects {
  constructor(
    private readonly ferrets: FerretProjectFactSource,
    private readonly registry: ProjectRegistry,
    private readonly repositories: RepositoryProbe,
    private readonly scratchRoots: readonly string[],
    /** The owner's home folder (a project there or above is the home project: the ownership table ranks its scan last). */
    private readonly home?: () => Promise<string>,
  ) {}

  /** The board for a ferret about to start. */
  async projectForStart(start: { readonly folder: string; readonly parent?: string }): Promise<BoardProjectId> {
    return await this.resolve(start.folder, start.parent, new Set());
  }

  /** The board a ferret works on: the stamped one, else resolved now from its folder and parent. */
  async projectOf(ferretId: string): Promise<BoardProjectId> {
    return await this.known(ferretId, new Set());
  }

  /**
   * The boards of many ferrets at once, by the same rule as {@link projectOf}, with the project list read ONE time. Hand it a
   * probe that keeps its answers (`KeptRepositories`): a folder then costs Git once, not once per call.
   */
  async projectsOf(ferretIds: readonly string[]): Promise<ReadonlyMap<string, BoardProjectId>> {
    const [listed, home] = await Promise.all([this.registry.projects(), this.home?.()]);
    const once = new FerretProjects(
      this.ferrets,
      { projects: async () => listed, repoOrder: async id => await this.registry.repoOrder(id) },
      this.repositories,
      this.scratchRoots,
      home === undefined ? undefined : async () => home,
    );
    const found = new Map<string, BoardProjectId>();
    for (let at = 0; at < ferretIds.length; at += AT_ONCE)
      await Promise.all(
        ferretIds.slice(at, at + AT_ONCE).map(async id => void found.set(id, await once.projectOf(id))),
      );
    return found;
  }

  private async known(ferretId: string, seen: Set<string>): Promise<BoardProjectId> {
    const facts = await this.ferrets.read(ferretId);
    if (facts === null) return UNFILED_PROJECT_ID;
    if (facts.projectId !== undefined) return facts.projectId;
    seen.add(ferretId);
    return await this.resolve(facts.folder, facts.parent, seen);
  }

  private async resolve(folder: string, parent: string | undefined, seen: Set<string>): Promise<BoardProjectId> {
    const [projects, commonDirectory, home, parentProjectId] = await Promise.all([
      this.registry.projects(),
      this.repositories.commonDirectory(folder),
      this.home?.(),
      parent === undefined || seen.has(parent) || seen.size >= MAX_PARENT_CHAIN
        ? Promise.resolve(undefined)
        : this.known(parent, seen),
    ]);
    return resolveFerretProject({
      folder,
      ...(parentProjectId === undefined ? {} : { parentProjectId }),
      projects,
      commonDirectory,
      scratchRoots: this.scratchRoots,
      ...(home === undefined ? {} : { home }),
    }).projectId;
  }
}

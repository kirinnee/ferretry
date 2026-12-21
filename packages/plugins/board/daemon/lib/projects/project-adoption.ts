/**
 * A FERRET REGISTERS THE REPOSITORY IT WORKS IN. The owner never has to: the first card a ferret makes while it
 * is on the Unfiled board, standing in a git repository under one of the daemon's `projectRoots`, registers that
 * repository as a project and puts the ferret on its board. A folder that is not a repository, the home folder itself, a temp or scratch folder, and a
 * repository outside every project root all stay Unfiled.
 *
 * Idempotent and race-safe: the registry dedupes on the repository, and the whole step runs serialized per
 * repository, so two ferrets in the same repository at once make one project.
 */
import { posix } from 'node:path';
import { type BoardProjectId, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import type { FerretProjectFactSource } from './ferret-projects.ts';
import { projectRootFor } from './paths.ts';
import type { ProjectRegistrar } from './ports.ts';
import { isUnderScratchRoot } from './project-resolution.ts';
import type { SerialRun } from './serial.ts';

/** Where a repository lives: its git common directory, and the folder of its main working tree. */
export interface RepositoryLocation {
  readonly commonDirectory: string;
  readonly root: string;
}

export interface RepositoryLocator {
  /** The repository containing `cwd`, or `null` outside one. Never rejects. */
  locate(cwd: string): Promise<RepositoryLocation | null>;
}

export interface FerretProjectStamp {
  /** Moves a ferret that is on the Unfiled board (or on none yet) to `projectId`; any other board is kept. */
  stamp(ferretId: string, projectId: BoardProjectId): Promise<void>;
}

/** The folders a repository must sit in to be registered, and the ones it never may. All absolute. */
export interface AdoptionPlaces {
  readonly projectRoots: readonly string[];
  readonly home: string;
  readonly scratchRoots: readonly string[];
}

export interface ProjectAdoptionPorts {
  readonly ferrets: FerretProjectFactSource;
  readonly repositories: RepositoryLocator;
  readonly registry: ProjectRegistrar;
  readonly stamp: FerretProjectStamp;
  /** Read on every adoption, so an edited `projectRoots` applies without a restart. */
  readonly places: () => Promise<AdoptionPlaces>;
  readonly serial: SerialRun;
}

export interface AdoptedProject {
  readonly projectId: BoardProjectId;
}

/** `~` and `~/…` against the home folder; every other root is taken as written. */
export const expandProjectRoots = (roots: readonly string[], home: string): readonly string[] =>
  roots.map(root => (root === '~' ? home : root.startsWith('~/') ? posix.join(home, root.slice(2)) : root));

/**
 * The folder to register for a repository, or `undefined` when it must stay Unfiled: its main working tree,
 * when that is inside a project root and is neither the home folder (nor above it) nor a temp or scratch folder.
 */
export const adoptableRoot = (location: RepositoryLocation, places: AdoptionPlaces): string | undefined => {
  const root = location.root;
  if (!posix.isAbsolute(root)) return undefined;
  if (projectRootFor(places.home, [root]) !== undefined) return undefined;
  if (isUnderScratchRoot(root, places.scratchRoots)) return undefined;
  const roots = places.projectRoots.filter(candidate => posix.isAbsolute(candidate));
  return projectRootFor(root, roots) === undefined ? undefined : root;
};

export class ProjectAdoption {
  constructor(private readonly ports: ProjectAdoptionPorts) {}

  /**
   * Registers the repository `ferretId` stands in and moves it onto that project's board, when it is on the
   * Unfiled board and its repository may be registered. `null` leaves the ferret where it was.
   */
  async adopt(ferretId: string): Promise<AdoptedProject | null> {
    const facts = await this.ports.ferrets.read(ferretId);
    if (facts === null) return null;
    if (facts.projectId !== undefined && facts.projectId !== UNFILED_PROJECT_ID) return null;
    const location = await this.ports.repositories.locate(facts.folder);
    if (location === null) return null;
    const root = adoptableRoot(location, await this.ports.places());
    if (root === undefined) return null;
    return await this.ports.serial.run(`project-adoption:${location.commonDirectory}`, async () => {
      const project = await this.ports.registry.register({ kind: 'confirmed-discovery', path: root });
      const projectId = project.id as BoardProjectId;
      await this.ports.stamp.stamp(ferretId, projectId);
      return { projectId };
    });
  }
}

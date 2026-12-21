import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { ChildEnvironment, SharedTree } from '@ferretry/kernel/contract';
import type {
  KeptBuildsFile,
  ProjectToolsFile,
  SkillFile,
  ToolApproval,
  ToolInstallApproval,
  ToolRequestApproval,
  ToolPackage,
} from '../../contract/index.ts';

/** Why the service said no: a status the route turns into the response, and a sentence a person reads (never a value). */
export class ToolsRefused extends Error {
  override readonly name = 'ToolsRefused';
  constructor(
    readonly status: 400 | 404 | 409 | 503,
    message: string,
  ) {
    super(message);
  }
}

/** The packages as added: a manifest and its skill folder, kept once however many projects install it. */
export interface PackageFiles {
  /** Stage complete old/new bytes; the project file selects them, never a partly rewritten folder. */
  stageReplacement?(project: string, pkg: ToolPackage, skill: readonly SkillFile[]): Promise<string>;
  /** Resolve a prior interrupted change from the effective project file; a held proposal stays pending. */
  settleReplacement?(tool: string): Promise<void>;
  replacementProject?(tool: string): Promise<string | undefined>;
  sweepRevisions?(tool: string): Promise<void>;
  /** The package and how many files its skill holds; `undefined` when none is stored (or it no longer checks). */
  read(
    tool: string,
    revision?: string,
  ): Promise<{ readonly package: ToolPackage; readonly skillFiles: number } | undefined>;
  list(): Promise<readonly string[]>;
  /** Stores the package; the manifest lands last, so a package exists only once its skill is whole. */
  put(pkg: ToolPackage, skill: readonly SkillFile[]): Promise<void>;
  remove(tool: string): Promise<void>;
  /** The files of the stored skill (path and text), `[]` when none is stored. */
  skill(tool: string, revision?: string): Promise<readonly SkillFile[]>;
  /** The skill folder, shared for this launch; `undefined` when the store does not hold it. */
  tree(tool: string, revision?: string): Promise<SharedTree | undefined>;
}

/** The per-project install files, as the kernel's config writer holds them. */
export interface InstallFiles {
  /** Every project's file in effect, by project id. */
  all(): ReadonlyMap<string, ProjectToolsFile>;
  etag(project: string): Promise<string>;
  /** Whether an edit of a project's file waits for the owner to confirm it (its tightened version is what is in effect). */
  held(project: string): boolean;
  /**
   * Writes a project's whole file, or removes it (`undefined`). A write the writer HOLDS for the owner is an answer, not a fault:
   * the edit is kept and waits. Throws {@link ToolsRefused} when the writer refuses it or the file moved.
   */
  write(project: string, file: ProjectToolsFile | undefined, ifMatch: string): Promise<InstallWrite>;
  /** Calls `listener` whenever a project's file in effect changes (an install added, removed, confirmed or edited by hand). */
  onChange(listener: () => void): () => void;
}

/** A registered project as Tools reads it: what installing needs, plus the facts the shared folder resolver matches a folder on. */
export interface KnownProject extends Pick<ProjectInfo, 'repos' | 'git'> {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly extraRepos?: ProjectInfo['extraRepos'];
}
/** The registered projects; empty when the Projects plugin is off. */
export type ProjectDirectory = () => Promise<readonly KnownProject[] | undefined>;
/**
 * The project a work folder is in, as Projects answers it (the one resolver, with the folder's own Git repository), so a work tree
 * made by hand under a broader project is the repository's project. `undefined` when none holds it, or Projects is off.
 */
export type ProjectOfFolder = (folder: string) => Promise<KnownProject | undefined>;

/** What a write to an install file came to: in effect, or kept for the owner to confirm (with the sentence to say so). */
export type InstallWrite = { readonly kind: 'written' } | { readonly kind: 'held'; readonly sentence: string };

/** A tool's flake, locked by the hash of its content. */
export interface ToolFlake {
  readonly ref: string;
  readonly lock: string;
}

/** What a program of a flake is now: its path, still being built, or why the last build failed. */
export type ProgramLocated =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly state: 'building' }
  | { readonly ok: false; readonly state: 'failed'; readonly sentence: string };

/**
 * The tool's own program, found in its pinned flake. Never a search of any package list, and NEVER a wait: a build takes minutes and a
 * run is one HTTP request that the listener resets when it idles too long, so builds run in the background.
 */
export interface ToolPrograms {
  /** Starts building the flake unless it is built or building (one build per locked flake); a failed one is started again. Never waits. */
  prepare(flake: ToolFlake, name: string): void;
  /** What `bin/<name>` of the flake is now. A flake not yet asked for starts building; a failure is told once and the build is started again. */
  locate(flake: ToolFlake, name: string): ProgramLocated;
  /** Drops what is remembered of the flake (its built path is gone), so the next ask builds it again. */
  forget(flake: ToolFlake): void;
  /** Where the flake's build stands, without starting one. A failed build stays `failed` until one succeeds. */
  state(flake: ToolFlake): FlakeState;
}

/** The two things keeping builds asks of the programs; nothing that only runs or prepares a tool needs them. */
export interface KeptProgramSlots {
  /** A released root must not leave a cached claim that its program is kept. */
  forget?(flake: ToolFlake): void;
  /** Takes a program built before this daemon started: it is ready, and nothing is built for it. */
  restore(flake: ToolFlake, out: string): void;
  /** The flakes being built or waiting to be. */
  building(): readonly ToolFlake[];
}

/** Where built programs are recorded. */
export interface KeptStore {
  read(): Promise<KeptBuildsFile['builds']>;
  write(builds: KeptBuildsFile['builds']): Promise<void>;
}

/** The folders that hold each build's out link (its Nix GC root), one per key. */
export interface BuildFolders {
  /** Makes the key's folder and answers where its out link goes. */
  link(key: string): Promise<string>;
  list(): Promise<readonly string[]>;
  drop(key: string): Promise<void>;
}

/** What each request for a newer version asked to approve, by its raise key. */
export interface ApprovalStore {
  get(key: string): Promise<ToolRequestApproval | undefined>;
  put(key: string, approval: ToolRequestApproval): Promise<void>;
}

export type FlakeState =
  | { readonly state: 'ready' | 'building' | 'unknown' }
  | { readonly state: 'failed'; readonly sentence: string };

/** What Nix itself says about a flake, for an update: nothing here builds one. */
export interface FlakeFacts {
  /** The `version` of the flake's package, or `undefined` when Nix cannot say. */
  version(flake: ToolFlake): Promise<string | undefined>;
  /** The hash that locks this flake address, or the sentence why it could not be fetched. */
  lock(ref: string): Promise<{ readonly lock: string } | { readonly refused: string }>;
}

/** Whether a built program is still in the Nix store. Needs no network. */
export interface StorePresence {
  present(out: string): Promise<boolean>;
}

/** What opening an install's secret pointers for one child came to: a handle the kernel opens at exec, or the names the store does not hold. */
export type EnvironmentOpened =
  | { readonly ok: true; readonly env: ChildEnvironment }
  | { readonly ok: false; readonly unknown: readonly string[] };

/** What a ferret's need asks the owner (REG-W4b-2). */
export interface NeedRequest {
  readonly project: KnownProject;
  readonly tool: string;
  readonly ferret: string;
  readonly why: string;
  /** What the owner is shown about the tool: its title, what it is for and the flake it would run. One line each. */
  readonly about: readonly string[];
  /** Set when a newer version is asked for: the revision to move to, and exactly what an Allow would change. */
  readonly install?: ToolInstallApproval;
  readonly update?: { readonly rev: string; readonly approval: ToolApproval };
}

/** The ask that came of it (`repeat`: one was open already, so none was raised), or why none could be raised. */
export type NeedRaised = { readonly ask: string; readonly repeat: boolean } | { readonly refused: string };

/** The owner's agenda, for the one thing Tools asks it: whether a ferret may have a tool. */
export interface NeedAsks {
  /** Raises the ask for this project and tool, or answers the one that is open. Never a second open one. */
  raise(request: NeedRequest): Promise<NeedRaised>;
}

/** A tool request the owner has not answered yet. */
export interface OpenNeed {
  readonly ask: string;
  /** The project's id. */
  readonly project: string;
  readonly tool: string;
  readonly ferret?: string;
  readonly at: string;
  readonly update?: true;
}

export interface OpenNeeds {
  open(): Promise<readonly OpenNeed[]>;
}

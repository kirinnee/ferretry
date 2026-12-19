import type { ChildEnvironment, SharedTree } from '@ferretry/kernel/contract';
import type { ProjectToolsFile, SkillFile, ToolPackage } from '../../contract/index.ts';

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
  /** The package and how many files its skill holds; `undefined` when none is stored (or it no longer checks). */
  read(tool: string): Promise<{ readonly package: ToolPackage; readonly skillFiles: number } | undefined>;
  list(): Promise<readonly string[]>;
  /** Stores the package; the manifest lands last, so a package exists only once its skill is whole. */
  put(pkg: ToolPackage, skill: readonly SkillFile[]): Promise<void>;
  remove(tool: string): Promise<void>;
  /** The files of the stored skill (path and text), `[]` when none is stored. */
  skill(tool: string): Promise<readonly SkillFile[]>;
  /** The skill folder, shared for this launch; `undefined` when the store does not hold it. */
  tree(tool: string): Promise<SharedTree | undefined>;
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
}

export interface KnownProject {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}
/** The registered projects; empty when the Projects plugin is off. */
export type ProjectDirectory = () => Promise<readonly KnownProject[] | undefined>;

/** What a write to an install file came to: in effect, or kept for the owner to confirm (with the sentence to say so). */
export type InstallWrite = { readonly kind: 'written' } | { readonly kind: 'held'; readonly sentence: string };

/** The tool's own program, found in its pinned flake (built there if it is not yet). Never a search of any package list. */
export interface ToolPrograms {
  /** The absolute path of `bin/<name>` in what the flake builds, or the sentence that says why there is none. */
  locate(
    flake: { readonly ref: string; readonly lock: string },
    name: string,
  ): Promise<{ readonly ok: true; readonly path: string } | { readonly ok: false; readonly sentence: string }>;
}

/** What opening an install's secret pointers for one child came to: a handle the kernel opens at exec, or the names the store does not hold. */
export type EnvironmentOpened =
  | { readonly ok: true; readonly env: ChildEnvironment }
  | { readonly ok: false; readonly unknown: readonly string[] };

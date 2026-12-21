import type { Instant } from '@ferretry/std';
import {
  type ProjectToolsFile,
  type SkillFile,
  type ToolCommand,
  type ToolCommandResult,
  type ToolPackage,
} from '../../contract/index.ts';
import {
  type InstallFiles,
  type InstallWrite,
  type KnownProject,
  type PackageFiles,
  ToolsRefused,
} from '../../daemon/lib/ports.ts';
import { ToolsService } from '../../daemon/lib/service.ts';
import { TimeLeftWatch } from '../../daemon/lib/time-left.ts';
import type { ToolMoves } from '../../daemon/lib/project-change.ts';
import { installApproval } from '../../daemon/lib/need-install.ts';

/**
 * The service as most tests use it: an act answers its own result. An act the writer HOLDS answers `{ held, sentence }` at run
 * time; the tests that mean that one say so with `toMatchObject({ held: true })`, which accepts either shape.
 */
type AnsweringService = Omit<ToolsService, 'add' | 'remove' | 'use'> & {
  add: (
    ...args: Parameters<ToolsService['add']>
  ) => Promise<Exclude<Awaited<ReturnType<ToolsService['add']>>, { held: true }>>;
  remove: (
    ...args: Parameters<ToolsService['remove']>
  ) => Promise<Exclude<Awaited<ReturnType<ToolsService['remove']>>, { held: true }>>;
  use: (
    ...args: Parameters<ToolsService['use']>
  ) => Promise<Exclude<Awaited<ReturnType<ToolsService['use']>>, { held: true }>>;
};

export const LOCK = `sha256-${'A'.repeat(43)}=`;
export const ID_A = '11111111-1111-4111-8111-111111111111';
export const ID_B = '22222222-2222-4222-8222-222222222222';
export const NOW = '2026-12-17T12:00:00.000Z' as Instant;

/** A package manifest that checks; `over` changes parts of it. */
export const manifest = (over: Partial<ToolPackage> = {}): ToolPackage => ({
  name: 'aws',
  title: 'AWS',
  describe: 'AWS command line, signed in with SSO',
  flake: { ref: 'github:example/aws-login', lock: LOCK },
  skill: 'skill',
  setup: { kind: 'oauth', describe: 'SSO in the browser' },
  secrets: [
    { name: 'AWS_SSO_START_URL', describe: 'your SSO start address', required: true },
    { name: 'AWS_PROFILE', describe: 'the profile to use', required: false },
  ],
  expiry: { every: '12h' },
  timeLeft: { command: ['aws-time-left'] },
  selfMaintaining: false,
  ...over,
});

export const skill = (): SkillFile[] => [
  { path: 'SKILL.md', content: '# AWS\nHow to use it.\n' },
  { path: 'references/profiles.md', content: 'profiles\n' },
];

export const PROJECTS: readonly KnownProject[] = [
  { id: ID_A, name: 'ferretry', path: '/work/ferretry' },
  { id: ID_B, name: 'liftoff-infra', path: '/work/liftoff' },
];

class FakePackages implements PackageFiles {
  constructor(private readonly installs: FakeInstalls) {}
  readonly stored = new Map<string, { package: ToolPackage; skill: readonly SkillFile[] }>();
  readonly archived = new Map<string, { package: ToolPackage; skill: readonly SkillFile[] }>();
  readonly replacements = new Map<
    string,
    {
      project: string;
      revision: string;
      before: { package: ToolPackage; skill: readonly SkillFile[] };
      after: { package: ToolPackage; skill: readonly SkillFile[] };
    }
  >();
  failSettle = false;
  readonly shared: string[] = [];
  failPut = false;
  async read(tool: string, revision?: string) {
    const found = this.#selected(tool, revision);
    return found === undefined ? undefined : { package: found.package, skillFiles: found.skill.length };
  }
  async list() {
    return [...this.stored.keys()];
  }
  async put(pkg: ToolPackage, files: readonly SkillFile[]) {
    if (this.failPut) throw new Error('disk full');
    this.stored.set(pkg.name, { package: pkg, skill: files });
  }
  async remove(tool: string) {
    this.stored.delete(tool);
    this.replacements.delete(tool);
  }
  async skill(tool: string, revision?: string) {
    return this.#selected(tool, revision)?.skill ?? [];
  }
  #selected(tool: string, revision?: string) {
    if (revision !== undefined) return this.archived.get(`${tool}/${revision}`);
    const replacement = this.replacements.get(tool);
    return replacement === undefined
      ? this.stored.get(tool)
      : this.installs.files.get(replacement.project)?.tools[tool]?.packageRevision === replacement.revision
        ? replacement.after
        : replacement.before;
  }
  async stageReplacement(project: string, pkg: ToolPackage, files: readonly SkillFile[]) {
    if (this.failPut) throw new Error('disk full');
    const before = this.#selected(pkg.name, this.installs.files.get(project)?.tools[pkg.name]?.packageRevision);
    if (before === undefined) throw new Error('no package');
    const revision = installApproval(pkg, files).packageHash;
    this.archived.set(
      `${pkg.name}/${installApproval(before.package, before.skill).packageHash}`,
      structuredClone(before),
    );
    this.archived.set(`${pkg.name}/${revision}`, { package: structuredClone(pkg), skill: structuredClone(files) });
    this.replacements.set(pkg.name, {
      project,
      revision,
      before: structuredClone(before),
      after: { package: structuredClone(pkg), skill: structuredClone(files) },
    });
    return revision;
  }
  async settleReplacement(tool: string) {
    const replacement = this.replacements.get(tool);
    if (replacement !== undefined && this.failSettle) throw new Error('process stopped before settling');
    if (replacement === undefined || this.installs.held(replacement.project)) return;
    this.stored.set(tool, this.#selected(tool)!);
    this.replacements.delete(tool);
  }
  async replacementProject(tool: string) {
    return this.replacements.get(tool)?.project;
  }
  async tree(tool: string, revision?: string) {
    this.shared.push(tool);
    return this.#selected(tool, revision) !== undefined ? ({ shared: tool } as never) : undefined;
  }
}

class FakeInstalls implements InstallFiles {
  files = new Map<string, ProjectToolsFile>();
  writes = 0;
  refuse: ToolsRefused | undefined;
  /** Projects whose next write is HELD for the owner: the file in effect stays as it was, and the project reads as held. */
  holdNext = new Set<string>();
  heldProjects = new Set<string>();
  /** When set, every write waits for it first: the point at which two acts on one tool would interleave. */
  pause: Promise<void> | undefined;
  /** The daemon dies at the next write, just before or just after it reaches the disk: the write never answers. */
  crash: 'before' | 'after' | undefined;
  onChange(): () => void {
    return () => undefined;
  }
  held(project: string) {
    return this.heldProjects.has(project);
  }
  all() {
    return this.files;
  }
  async etag(project: string) {
    return this.files.has(project) ? `etag-${String(this.writes)}` : 'absent';
  }
  async write(project: string, file: ProjectToolsFile | undefined): Promise<InstallWrite> {
    await this.pause;
    if (this.refuse !== undefined) throw this.refuse;
    if (this.holdNext.has(project)) {
      this.holdNext.delete(project);
      this.heldProjects.add(project);
      return { kind: 'held', sentence: 'the change waits for the owner to confirm it (names a secret)' };
    }
    const crash = this.crash;
    this.crash = undefined;
    if (crash === 'before') await new Promise(() => undefined);
    this.writes += 1;
    if (file === undefined) this.files.delete(project);
    else this.files.set(project, file);
    if (crash === 'after') await new Promise(() => undefined);
    return { kind: 'written' };
  }
}

export function world(projects: readonly KnownProject[] | 'off' = PROJECTS) {
  const installs = new FakeInstalls();
  const packages = new FakePackages(installs);
  /** Set by a test that updates: `ToolUpdates` itself. */
  const moves: { current?: ToolMoves } = {};
  /** The time-left runner over the same files; `run` is what a test says a script printed (default: nothing could be run). */
  const script: { run: (command: ToolCommand, expectedPackage?: ToolPackage) => Promise<ToolCommandResult> } = {
    run: async () => ({ ran: false, refused: 'not run in this test' }),
  };
  /** The kernel's clock as the runner reads it; a test moves it. */
  const clock = { ms: Date.parse(NOW) };
  const logs: string[] = [];
  const watch = new TimeLeftWatch({
    installs,
    packages,
    run: async (command, expectedPackage) => await script.run(command, expectedPackage),
    nowMs: () => clock.ms,
    log: line => logs.push(line),
  });
  const service = new ToolsService({
    packages,
    installs,
    projects: async () => (projects === 'off' ? undefined : projects),
    now: () => NOW,
    watch: () => watch,
    moves: {
      apply: async (project, entry, step) => await (moves.current as ToolMoves).apply(project, entry, step),
      back: async (project, tool, entry) => await (moves.current as ToolMoves).back(project, tool, entry),
    },
  });
  /** The daemon started again: a new service over the same files. */
  const restart = (): AnsweringService =>
    new ToolsService({
      packages,
      installs,
      projects: async () => (projects === 'off' ? undefined : projects),
      now: () => NOW,
      watch: () => watch,
    }) as unknown as AnsweringService;
  return {
    packages,
    installs,
    moves,
    restart,
    watch,
    script,
    clock,
    logs,
    service: service as unknown as AnsweringService,
  };
}

export const addRequest = (over: Record<string, unknown> = {}) =>
  ({ project: 'ferretry', as: 'personal', package: { manifest: manifest(), skill: skill() }, ...over }) as never;

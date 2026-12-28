/**
 * ONE NOTICE PER PROJECT (point 129): the first time a project has a tool with a login (kubectl, argocd, aws, …), the person is told, once,
 * that a ferret now asks before it changes things, reads passwords or keys, deletes, or runs a word nobody knows, and that looking at things
 * runs by itself. The rules apply at once and nothing waits for the notice; it only says what changed. A notice the person dismissed is not
 * raised again (the project is written down as told), and a notice that is still open is never raised twice (one key per project).
 */
import { type AsksApiV2, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import type { StatePort } from '@ferretry/kernel/contract';
import { TOOL_NOTICES_STATE, type ProjectToolsFile } from '../../../contract/index.ts';

export interface ToolNoticeDeps {
  readonly state: StatePort;
  readonly asks: () => AsksApiV2 | undefined;
  readonly installs: () => ReadonlyMap<string, ProjectToolsFile>;
  /** The program a tool is run as when it has rows (kubectl, …), `undefined` when it has none. */
  readonly guardedProgram: (tool: string) => Promise<string | undefined>;
  /** A project's name as a person knows it, `undefined` when it is gone. */
  readonly projectName: (project: string) => Promise<string | undefined>;
  readonly warn: (message: string) => void;
}

const KEY_PREFIX = 'tools.acts-notice:';

/** The words of the notice: a title that says what changed, and what to do about it. Names only, never a value. */
export function noticeWords(
  programs: readonly string[],
  project: string,
): {
  readonly title: string;
  readonly why: string;
  readonly howToResolve: string;
} {
  const named = programs.join(', ');
  return {
    title: `${named} in ${project}: you are asked before a ferret changes things`,
    why: `A ferret now asks you before it changes things, reads passwords or keys, deletes things or runs a word nobody knows with ${named} in ${project}. Looking at things runs by itself. This applies from now on.`,
    howToResolve: 'Change a rule in Settings › Tools, or press Done to leave it as it is.',
  };
}

export class ToolActsNotice {
  /** One pass at a time: two changes of the files never raise one project's notice twice. */
  #tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ToolNoticeDeps) {}

  /** Looks at every project and tells the ones not told yet. Safe to call at any change; never throws. */
  pass(): Promise<void> {
    this.#tail = this.#tail
      .then(() => this.#run())
      .catch(() => this.deps.warn('Tools: could not tell a project about its new rules'));
    return this.#tail;
  }

  async #run(): Promise<void> {
    const asks = this.deps.asks();
    if (asks === undefined) return;
    const read = await this.deps.state.read(TOOL_NOTICES_STATE).catch(() => undefined);
    const told = new Set(read?.ok === true ? (read.value?.told ?? []) : []);
    for (const [project, file] of this.deps.installs()) {
      if (told.has(project)) continue;
      const programs = new Set<string>();
      for (const tool of Object.keys(file.tools)) {
        const program = await this.deps.guardedProgram(tool);
        if (program !== undefined) programs.add(program);
      }
      if (programs.size === 0) continue;
      const name = await this.deps.projectName(project);
      if (name === undefined) continue;
      const words = noticeWords([...programs].sort(), name);
      const key = `${KEY_PREFIX}${project}`;
      await asks.raise(
        {
          kind: 'notice',
          title: words.title.slice(0, 120),
          why: words.why.slice(0, 600),
          howToResolve: words.howToResolve,
          urgency: 1,
          about: { kind: 'machine' },
          raisedBy: 'daemon',
        },
        { requestId: `${KEY_PREFIX}raise:${project}`, raiseKey: RaiseKeySchema.parse(key), mode: 'standing' },
      );
      // Written down after it was raised: a crash between the two raises it once more under the same key, which Asks answers with the open one.
      const written = await this.deps.state.update(TOOL_NOTICES_STATE, current => ({
        format: 1 as const,
        told: [...new Set([...(current?.told ?? []), project])].slice(-500),
      }));
      if (written.ok) told.add(project);
    }
  }
}

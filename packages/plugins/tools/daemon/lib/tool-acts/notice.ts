/**
 * ONE NOTICE (point 129): the first time projects hold a tool with a login (kubectl, argocd, aws, …), the person is told, once, that a ferret
 * now asks before it changes things, reads passwords or keys, deletes, or runs a word nobody knows, and that looking at things runs by itself.
 * The rules apply at once and nothing waits for the notice; it only says what changed. Every project found in one pass is named in the SAME
 * notice, so a computer with eight projects is told once, not eight times, and a project that holds such a tool later is not announced again. A notice the person dismissed is not raised again (its projects
 * are written down as told), and one that is still open is never raised twice (one key per notice).
 */
import { type AsksApiV2, clipAtWord, NOTICE_TITLE_LENGTH, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import type { StatePort } from '@ferretry/kernel/contract';
import { type ProjectToolsFile, TOOL_NOTICES_STATE } from '../../../contract/index.ts';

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
/** At most this many project names stand in the notice; the rest are counted. */
const NAMES_SHOWN = 8;

/** The words of the notice: a title that says what changed, and what to do about it. Names only, never a value. */
export function noticeWords(
  programs: readonly string[],
  projects: readonly string[],
): { readonly title: string; readonly why: string; readonly howToResolve: string } {
  const named = programs.join(', ');
  const shown = projects.slice(0, NAMES_SHOWN).join(', ');
  const onlyOne = `${named} in ${projects[0] ?? ''}: a ferret now asks first`;
  const where =
    projects.length > NAMES_SHOWN ? `${shown} and ${String(projects.length - NAMES_SHOWN)} more projects` : shown;
  return {
    title: clipAtWord(
      projects.length === 1 && onlyOne.length <= NOTICE_TITLE_LENGTH
        ? onlyOne
        : `${named} in ${projects.length === 1 ? 'a project' : `${String(projects.length)} projects`}: a ferret now asks first`,
      NOTICE_TITLE_LENGTH,
    ),
    // The first line is the one short sentence a list shows; the rest says the rest.
    why: `A ferret now asks you before it changes things with ${named}.\nIt also asks before it reads passwords or keys, deletes things or runs a command Ferretry does not know. Looking at things runs by itself. This applies from now on, in: ${where}.`,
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
      .catch(() => this.deps.warn('Tools: could not tell the projects about their new rules'));
    return this.#tail;
  }

  async #run(): Promise<void> {
    const asks = this.deps.asks();
    if (asks === undefined) return;
    const read = await this.deps.state.read(TOOL_NOTICES_STATE).catch(() => undefined);
    const told = new Set(read?.ok === true ? (read.value?.told ?? []) : []);
    // ONE notice for the whole computer (the owner's rule): once any project was told, the rest are not announced again.
    if (told.size > 0) return;
    const programs = new Set<string>();
    const found: { readonly id: string; readonly name: string }[] = [];
    for (const [project, file] of this.deps.installs()) {
      if (told.has(project)) continue;
      const here = new Set<string>();
      for (const tool of Object.keys(file.tools)) {
        const program = await this.deps.guardedProgram(tool).catch(() => undefined);
        if (program !== undefined) here.add(program);
      }
      if (here.size === 0) continue;
      const name = await this.deps.projectName(project).catch(() => undefined);
      if (name === undefined) continue;
      for (const program of here) programs.add(program);
      found.push({ id: project, name });
    }
    if (found.length === 0) return;
    found.sort((a, b) => a.id.localeCompare(b.id));
    const words = noticeWords(
      [...programs].sort(),
      found.map(project => project.name),
    );
    // ONE key for the whole computer (a key takes only letters, digits and : _ . / - and 192 characters, so a list of ids cannot be one): a pass
    // that runs again after a crash before the projects were written down raises the same notice, which Asks answers with the open one.
    const key = `${KEY_PREFIX}computer`;
    try {
      await asks.raise(
        {
          kind: 'notice',
          title: words.title,
          why: words.why.slice(0, 600),
          howToResolve: words.howToResolve,
          urgency: 1,
          about: { kind: 'machine' },
          raisedBy: 'daemon',
        },
        {
          requestId: `${KEY_PREFIX}raise:computer`,
          raiseKey: RaiseKeySchema.parse(key),
          mode: 'standing',
        },
      );
    } catch {
      // Not told, so not written down: the next pass tries again.
      this.deps.warn('Tools: could not raise the notice about the new rules');
      return;
    }
    // Written down after it was raised: a crash between the two raises the same notice once more under the same key, which Asks answers with the open one.
    await this.deps.state.update(TOOL_NOTICES_STATE, current => ({
      format: 1 as const,
      told: [...new Set([...(current?.told ?? []), ...found.map(project => project.id)])].slice(-500),
    }));
  }
}

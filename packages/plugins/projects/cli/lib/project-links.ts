import type { ProjectInfo } from '../../contract/index.ts';
import { ProjectInputError } from './project-controller.ts';

/** A runtime as a person knows it: the stored name a file keeps, and the words that name it on every screen. */
export interface LinkRuntime {
  readonly name: string;
  readonly words: string;
}
/** A Git account as a person knows it: the id the registry keeps and the name shown. */
export interface LinkAccount {
  readonly id: string;
  readonly name: string;
}

/**
 * What `fy project link` and `fy project show` need beyond the registry: the runtimes and Git accounts by name, what a project links now, the
 * person's own writes, and the ferret's ask. A list that cannot be read (Runtimes or Git accounts is off) is `undefined`, never an empty one.
 */
export interface LinkGateway {
  runtimes(): Promise<readonly LinkRuntime[] | undefined>;
  gitAccounts(): Promise<readonly LinkAccount[] | undefined>;
  /** The runtime the project's settings name; `undefined`: none (the machine's default applies). */
  runtimeOf(project: ProjectInfo): Promise<string | undefined>;
  setRuntime(project: ProjectInfo, runtime: string): Promise<void>;
  setAccounts(project: ProjectInfo, accounts: readonly string[]): Promise<void>;
  /** The ferret's ask, as one settings ask; answers the daemon's own sentence. */
  ask(changes: readonly AskedChange[], why: string): Promise<string>;
}

export interface AskedChange {
  readonly path: string;
  readonly key: readonly string[];
  readonly value: unknown;
}

export interface LinkOptions {
  readonly runtime?: string | undefined;
  readonly git: readonly string[];
  readonly why?: string | undefined;
  readonly json?: boolean | undefined;
}

const refuse = (message: string): never => {
  throw new ProjectInputError(message);
};
const asJson = (value: unknown): string => JSON.stringify(value, null, 2);

const projectFile = (project: ProjectInfo): string => `projects/${project.id}.yaml`;

/** What a project links now, by names only: the runtime in its words, and the Git accounts by their names. */
export interface ProjectLinks {
  readonly runtime?: string;
  readonly gitAccounts: readonly string[];
}

/** `fy project link` and the lines `fy project show` adds. */
export class ProjectLinker {
  constructor(
    private readonly gateway: LinkGateway,
    private readonly out: (text: string) => void,
    /** Whether this runs inside a ferret's own pane: then the change is an ask, and a person decides. */
    private readonly inPane: boolean,
    private readonly binary: string,
  ) {}

  /** What the project links now (names only); each half is left out when its list cannot be read. */
  async linksOf(project: ProjectInfo): Promise<ProjectLinks> {
    const [runtimes, accounts, stored] = await Promise.all([
      this.gateway.runtimes().catch(() => undefined),
      this.gateway.gitAccounts().catch(() => undefined),
      this.gateway.runtimeOf(project).catch(() => undefined),
    ]);
    const runtime = stored === undefined ? undefined : (runtimes?.find(each => each.name === stored)?.words ?? stored);
    const known = new Map((accounts ?? []).map(account => [account.id, account.name]));
    return {
      ...(runtime === undefined ? {} : { runtime }),
      gitAccounts: (project.accounts ?? []).map(id => known.get(id) ?? 'an account that is gone'),
    };
  }

  /** The lines `project show` adds under the project's own line. */
  linesOf(links: ProjectLinks): readonly string[] {
    return [
      `  runtime: ${links.runtime ?? 'none set: the machine’s default'}`,
      `  Git accounts: ${links.gitAccounts.length === 0 ? 'none' : links.gitAccounts.join(', ')}`,
    ];
  }

  /**
   * `fy project link <project> --runtime <name> --git <account>... [--why "<reason>"]`. A person at the machine changes it at once by the
   * routes the app uses; a ferret in its pane asks, in ONE request for both, and a person decides. Nothing is guessed: an unknown project,
   * runtime or account, and a link that is so already, are each one sentence.
   */
  async link(project: ProjectInfo, options: LinkOptions): Promise<void> {
    if (options.runtime === undefined && options.git.length === 0)
      refuse(
        `nothing to change: name --runtime <name> and/or --git <account> (see \`${this.binary} project show ${project.id}\`)`,
      );
    const runtime = options.runtime === undefined ? undefined : await this.runtimeNamed(options.runtime);
    const accounts = options.git.length === 0 ? undefined : await this.accountsNamed(options.git);
    const now = {
      runtime: await this.gateway.runtimeOf(project).catch(() => undefined),
      accounts: project.accounts ?? [],
    };
    const runtimeChanges = runtime !== undefined && runtime.name !== now.runtime;
    const accountsChange =
      accounts !== undefined &&
      (accounts.length !== now.accounts.length || accounts.some((account, at) => account.id !== now.accounts[at]));
    if (!runtimeChanges && !accountsChange)
      refuse(
        `nothing to change: ${project.name} already uses ${this.said(
          runtime?.words,
          accounts?.map(each => each.name),
        )}.`,
      );
    const wanted = {
      ...(runtimeChanges ? { runtime: runtime.words } : {}),
      ...(accountsChange ? { gitAccounts: accounts.map(account => account.name) } : {}),
    };
    if (this.inPane) {
      const why = options.why?.trim() ?? '';
      if (why === '')
        refuse(
          `Only a person links a project to a login or a Git account. Ask, with the reason in plain words: ${this.binary} project link ${project.id} ${runtimeChanges ? '--runtime <name> ' : ''}${accountsChange ? '--git <account> ' : ''}--why "<reason>"`,
        );
      const changes: AskedChange[] = [
        ...(runtimeChanges ? [{ path: projectFile(project), key: ['defaults', 'runtime'], value: runtime.name }] : []),
        // The account ids: the list that keeps them says each by its name on the card.
        ...(accountsChange
          ? [{ path: projectFile(project), key: ['accounts'], value: accounts.map(account => account.id) }]
          : []),
      ];
      const answer = await this.gateway.ask(changes, why);
      this.out(options.json === true ? asJson({ asked: wanted, answer }) : answer);
      return;
    }
    // At the machine, by the routes the app uses: the file first, then the list, as the request's yes does.
    if (runtimeChanges) await this.gateway.setRuntime(project, runtime.name);
    if (accountsChange)
      await this.gateway.setAccounts(
        project,
        accounts.map(account => account.id),
      );
    this.out(
      options.json === true
        ? asJson({ linked: wanted })
        : `${project.name} now uses ${this.said(runtimeChanges ? runtime.words : undefined, accountsChange ? accounts.map(each => each.name) : undefined)}.`,
    );
  }

  private said(runtime: string | undefined, accounts: readonly string[] | undefined): string {
    const parts = [
      ...(runtime === undefined ? [] : [`the runtime ${runtime}`]),
      ...(accounts === undefined
        ? []
        : [accounts.length === 0 ? 'no Git account' : `the Git accounts ${accounts.join(', ')}`]),
    ];
    return parts.join(' and ');
  }

  private async runtimeNamed(typed: string): Promise<LinkRuntime> {
    const runtimes = await this.gateway.runtimes().catch(() => undefined);
    if (runtimes === undefined)
      return refuse('Runtimes is off or cannot be read, so no runtime can be named. Nothing was changed.');
    const word = typed.trim().toLowerCase();
    const found = runtimes.filter(each => each.name === typed.trim() || each.words.toLowerCase() === word);
    if (found.length > 1)
      refuse(
        `more than one runtime is called "${typed}" (${found.map(each => each.name).join(', ')}); say which by its stored name`,
      );
    return (
      found[0] ??
      refuse(`no runtime "${typed}"; the runtimes are: ${runtimes.map(each => each.name).join(', ') || 'none'}`)
    );
  }

  private async accountsNamed(typed: readonly string[]): Promise<readonly LinkAccount[]> {
    const accounts = await this.gateway.gitAccounts().catch(() => undefined);
    if (accounts === undefined)
      return refuse('Git accounts is off or cannot be read, so no account can be named. Nothing was changed.');
    const chosen: LinkAccount[] = [];
    for (const word of typed) {
      const wanted = word.trim().toLowerCase();
      const found = accounts.filter(each => each.id === word.trim() || each.name.toLowerCase() === wanted);
      if (found.length > 1) refuse(`more than one Git account is called "${word}"; say which by its id`);
      const [account] = found;
      if (account === undefined)
        return refuse(
          `no Git account "${word}"; the accounts are: ${accounts.map(each => each.name).join(', ') || 'none'}`,
        );
      if (!chosen.some(each => each.id === account.id)) chosen.push(account);
    }
    return chosen;
  }
}

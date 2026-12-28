/**
 * The optional backup of project settings to ONE private repository per (account, owner).
 *
 * Off until a person turns it on. Then, a minute after the last change, Ferretry writes one commit holding a settings file per
 * project (`files.ts` builds them, from one allow-list) to `<owner>/ferretry-backup`. It never makes a repository public, never
 * writes to one that is not its own (no marker file) or that stopped being private, and when GitHub will not let the account
 * make the repository the backup stays off and says why. Turning it off leaves the repository on GitHub alone.
 */
import { ApiError, type Log, type StatePort } from '@ferretry/kernel/contract';
import type { ProjectsApi, ProjectInfo, ProjectSettings } from '@ferretry/plugin-projects/contract';
import type { ProjectId } from '@ferretry/plugin-projects/contract';
import {
  BACKUP_DEBOUNCE_MS,
  BACKUP_MAX_PROJECTS,
  BACKUP_MAX_REMOTES,
  BACKUP_PROJECTS_FOLDER,
  BACKUP_RETRY_MS,
  BACKUP_REPO_NAME,
  BACKUP_WORDS,
  type BackupOffer,
  type BackupRestoreAnswer,
  type BackupRestoreOffer,
  type BackupStatus,
  type BackupTargetRecord,
  type BackupTargetView,
  GIT_ACCOUNT_CODES,
  type GitAccount,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
  GitBackupState,
} from '../../../contract/index.ts';
import { buildBackup, expandPath, readBackupDocument, type BackupDocument } from './files.ts';
import { BackupFailure, BackupGithub, BackupWait, blobSha } from './github.ts';
import { projectViews } from './owners.ts';

export interface BackupDeps {
  readonly accounts: {
    list(): Promise<readonly GitAccount[]>;
    api(account: GitAccountId, call: GitApiCall): Promise<GitApiAnswer>;
  };
  readonly projects: () => ProjectsApi | undefined;
  readonly state: StatePort;
  readonly after: (delayMs: number, fn: () => void) => () => void;
  readonly now: () => string;
  readonly home: () => string;
  readonly folderExists: (path: string) => Promise<boolean>;
  readonly log: Log;
}

const EMPTY = { format: 1 as const, targets: [] as BackupTargetRecord[] };
const shortId = (id: string): string => id.slice(0, 8);
const fileId = (path: string): string | undefined => /-([0-9a-f]{8})\.yaml$/u.exec(path)?.[1];
const same = (a: BackupTargetRecord, account: string, owner: string): boolean =>
  a.account === account && a.owner.toLowerCase() === owner.toLowerCase();

/** What a restore tells its caller as it goes: each project registered, each account link set (the new id here). */
export interface RestoreSaid {
  readonly registered?: (id: string) => Promise<void>;
  readonly accountsChanged?: (id: string) => Promise<void>;
}

export class BackupService {
  readonly #github = new Map<GitAccountId, BackupGithub>();
  #timer: (() => void) | undefined;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: BackupDeps) {}

  // ─── what the screen shows ──────────────────────────────────────────────────────────────────────────────────────────

  async status(id: GitAccountId): Promise<BackupStatus> {
    const account = await this.#account(id);
    const records = (await this.#file()).targets.filter(record => record.account === id);
    const owners = await this.#owners(account);
    for (const record of records)
      if (!owners.has(record.owner.toLowerCase()))
        owners.set(record.owner.toLowerCase(), { owner: record.owner, projects: [] });
    const targets = [...owners.values()]
      .map(({ owner, projects }) =>
        this.#view(
          account,
          owner,
          projects.length,
          records.find(r => same(r, id, owner)),
        ),
      )
      .sort((a, b) => Number(b.kind === 'user') - Number(a.kind === 'user') || a.owner.localeCompare(b.owner));
    return { account: id, targets };
  }

  /** The owners this account's projects land under, with the projects of each. The account's own login is always there. */
  async #owners(account: GitAccount): Promise<Map<string, { owner: string; projects: ProjectInfo[] }>> {
    const owners = new Map<string, { owner: string; projects: ProjectInfo[] }>([
      [account.login.toLowerCase(), { owner: account.login, projects: [] }],
    ]);
    for (const project of (await this.deps.projects()?.list()) ?? []) {
      for (const [key, view] of projectViews(project, account)) {
        const target = owners.get(key) ?? { owner: view.owner, projects: [] };
        target.projects.push(view.project);
        owners.set(key, target);
      }
    }
    return owners;
  }

  #view(
    account: GitAccount,
    owner: string,
    projects: number,
    record: BackupTargetRecord | undefined,
  ): BackupTargetView {
    return {
      owner,
      kind: owner.toLowerCase() === account.login.toLowerCase() ? 'user' : 'org',
      enabled: record?.enabled ?? false,
      repo: `${owner}/${BACKUP_REPO_NAME}`,
      projects,
      ...(record?.lastBackupAt === undefined ? {} : { lastBackupAt: record.lastBackupAt }),
      ...(record?.refused === undefined ? {} : { refused: record.refused }),
      ...(record?.problem === undefined ? {} : { problem: record.problem }),
    };
  }

  // ─── the switch ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Turns backup on or off for one owner of an account, and says in one sentence what happened. */
  async setEnabled(
    id: GitAccountId,
    ownerAsked: string,
    enabled: boolean,
  ): Promise<{ target: BackupTargetView; said: string }> {
    const account = await this.#account(id);
    const owners = await this.#owners(account);
    const known = owners.get(ownerAsked.toLowerCase()) ?? { owner: ownerAsked, projects: [] };
    const stored = (await this.#file()).targets.find(record => same(record, id, ownerAsked));
    if (!owners.has(ownerAsked.toLowerCase()) && stored === undefined)
      throw new ApiError(404, 'that is not an owner of this account’s projects', GIT_ACCOUNT_CODES.invalidRequest);
    const owner = stored?.owner ?? known.owner;
    if (!enabled) {
      await this.#edit(owner, id, record => ({ ...record, enabled: false }));
      return { target: await this.#viewOf(account, owner, known.projects.length), said: BACKUP_WORDS.keptOnTurnOff };
    }
    await this.#edit(owner, id, record => {
      const { refused: _refused, problem: _problem, ...rest } = record;
      return { ...rest, enabled: true };
    });
    // A write already waiting for another owner stays scheduled: only this owner runs now.
    const outcome = await this.#serial(() => this.#runOne(account, owner)).catch(() => 'retry' as const);
    if (outcome === 'retry') this.#schedule(BACKUP_RETRY_MS);
    const target = await this.#viewOf(account, owner, known.projects.length);
    const said =
      target.refused ?? target.problem ?? `Backup is on. Ferretry keeps ${target.repo} private and up to date.`;
    return { target, said };
  }

  async #viewOf(account: GitAccount, owner: string, projects: number): Promise<BackupTargetView> {
    const record = (await this.#file()).targets.find(each => same(each, account.id, owner));
    return this.#view(account, owner, projects, record);
  }

  // ─── the work ───────────────────────────────────────────────────────────────────────────────────────────────────────

  /** A change happened: write it a minute after the last one. */
  changed(): void {
    this.#schedule(BACKUP_DEBOUNCE_MS);
  }

  /** A project left this machine: its file leaves each enabled backup at the next commit. */
  async projectRemoved(id: string): Promise<void> {
    const short = shortId(id);
    let any = false;
    await this.#write(file => ({
      ...file,
      targets: file.targets.map(record => {
        if (!record.enabled || record.removals.includes(short)) return record;
        any = true;
        return { ...record, removals: [...record.removals, short].slice(-256) };
      }),
    }));
    if (any) this.changed();
  }

  /** An account was disconnected: its switches go with it. The repositories on GitHub are left alone. */
  async accountGone(id: string): Promise<void> {
    await this.#write(file => ({ ...file, targets: file.targets.filter(record => record.account !== id) }));
  }

  #schedule(delayMs: number): void {
    this.#cancel();
    this.#timer = this.deps.after(delayMs, () => {
      this.#timer = undefined;
      void this.runAll();
    });
  }

  #cancel(): void {
    this.#timer?.();
    this.#timer = undefined;
  }

  /** One run at a time: the switch, the timer and a retry never write the repository together. */
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(work);
    this.#chain = next.catch(() => undefined);
    return next;
  }

  /** Every enabled target, one after the other. A failure of one never stops the rest. */
  runAll(): Promise<void> {
    return this.#serial(async () => {
      let retry = false;
      for (const record of (await this.#file()).targets.filter(each => each.enabled)) {
        const account = (await this.deps.accounts.list()).find(each => each.id === record.account);
        if (account === undefined) continue;
        const outcome = await this.#runOne(account, record.owner).catch(() => 'retry' as const);
        if (outcome === 'retry') retry = true;
      }
      if (retry) this.#schedule(BACKUP_RETRY_MS);
    }).catch(() => undefined);
  }

  /** Resolves when the run in progress (if any) is over. */
  async settled(): Promise<void> {
    await this.#chain;
  }

  #githubFor(account: GitAccountId): BackupGithub {
    let github = this.#github.get(account);
    if (github === undefined) {
      github = new BackupGithub(call => this.deps.accounts.api(account, call));
      this.#github.set(account, github);
    }
    return github;
  }

  /** One target, start to finish. Never throws; answers whether it should be tried again later. */
  async #runOne(account: GitAccount, owner: string): Promise<'done' | 'retry'> {
    const github = this.#githubFor(account.id);
    const note = (change: Partial<BackupTargetRecord>, clear: readonly (keyof BackupTargetRecord)[] = []) =>
      this.#edit(owner, account.id, record => {
        const next: Record<string, unknown> = { ...record, ...change };
        for (const key of clear) delete next[key];
        return next as BackupTargetRecord;
      });
    const refuse = (refused: string) => note({ enabled: false, refused }, ['problem']);
    try {
      const record = (await this.#file()).targets.find(each => same(each, account.id, owner));
      if (record === undefined || !record.enabled) return 'done';
      const kind = owner.toLowerCase() === account.login.toLowerCase() ? 'user' : 'org';
      let repo = await github.repo(owner);
      let ours = record.createdByUs === true;
      if (repo === undefined) {
        const made = await github.create(owner, kind);
        if (made.kind === 'refused') {
          await refuse(BACKUP_WORDS.creationRefused(owner));
          return 'done';
        }
        repo = made.repo;
        ours = true;
        await note({ createdByUs: true });
      }
      if (!repo.private) {
        await note({ problem: BACKUP_WORDS.notPrivate });
        return 'done';
      }
      if (!ours && !(await github.hasMarker(owner, repo.branch))) {
        await refuse(BACKUP_WORDS.notOurs);
        return 'done';
      }
      const home = this.deps.home();
      const projects = (await this.#owners(account)).get(owner.toLowerCase())?.projects ?? [];
      const api = this.deps.projects();
      const built = buildBackup(
        await Promise.all(
          projects.map(async project => ({
            project,
            settings: await this.#settings(api, project),
          })),
        ),
        home,
      );
      // A project that cannot be written stops only itself: the others go, and the problem line says how many were left out.
      const leftOut =
        built.left.large.length + built.left.secret.length === 0
          ? undefined
          : BACKUP_WORDS.leftOut(built.left.large.length, built.left.secret.length, built.files.size - 2);
      const { head, files } = await github.files(owner, repo.branch);
      const here = new Map(files.map(file => [file.path, file.sha]));
      const write = new Map([...built.files].filter(([path, text]) => here.get(path) !== blobSha(text)));
      const gone = new Set(record.removals);
      const remove = files
        .map(file => file.path)
        .filter(
          path =>
            path.startsWith(`${BACKUP_PROJECTS_FOLDER}/`) && gone.has(fileId(path) ?? '') && !built.files.has(path),
        );
      if (write.size === 0 && remove.length === 0) {
        await (leftOut === undefined ? note({ removals: [] }, ['problem']) : note({ removals: [], problem: leftOut }));
        return 'done';
      }
      const message = write.size + remove.length === 1 ? 'Back up one project’s settings' : 'Back up project settings';
      await github.commit(owner, repo.branch, head, write, remove, message, async () => {
        const again = await github.repo(owner);
        return again?.private === true;
      });
      await (leftOut === undefined
        ? note({ lastBackupAt: this.deps.now(), removals: [] }, ['problem'])
        : note({ lastBackupAt: this.deps.now(), removals: [], problem: leftOut }));
      return 'done';
    } catch (error) {
      if (error instanceof BackupWait) {
        await note({ problem: BACKUP_WORDS.wait }).catch(() => undefined);
        return 'retry';
      }
      if (error instanceof BackupFailure) {
        const problem = error.message === 'private-changed' ? BACKUP_WORDS.notPrivate : error.message;
        await note({ problem: problem.slice(0, 300) }).catch(() => undefined);
        return error.message === 'private-changed' ? 'done' : 'retry';
      }
      this.deps.log.warn('git-accounts: a project settings backup did not finish', { account: account.id });
      await note({ problem: 'The backup could not reach GitHub. Ferretry will try again.' }).catch(() => undefined);
      return 'retry';
    }
  }

  async #settings(api: ProjectsApi | undefined, project: ProjectInfo): Promise<ProjectSettings | undefined> {
    try {
      return await api?.settings(project.id);
    } catch {
      return undefined;
    }
  }

  // ─── restore ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * The backups this account can see, offered ONLY for an owner whose backup holds none of the projects already here (a new
   * machine). Needs the repository to exist, be private and hold our marker.
   */
  async offers(id: GitAccountId): Promise<BackupRestoreOffer> {
    const account = await this.#account(id);
    const github = this.#githubFor(id);
    const offers: BackupOffer[] = [];
    try {
      const owners = [account.login, ...(await github.orgs())];
      for (const owner of owners) {
        const found = await this.#read(account, github, owner);
        if (found === undefined) continue;
        const projects = await this.#classify(found.documents, id);
        if (projects.length === 0 || projects.some(project => project.state === 'here')) continue;
        offers.push({ owner, repo: `${owner}/${BACKUP_REPO_NAME}`, projects });
      }
    } catch (error) {
      if (!(error instanceof BackupWait || error instanceof BackupFailure)) throw error;
    }
    return { account: id, offers };
  }

  /** The documents of one owner's backup, or `undefined` when there is none we may read (absent, public, or not ours). */
  async #read(
    _account: GitAccount,
    github: BackupGithub,
    owner: string,
  ): Promise<{ documents: readonly BackupDocument[] } | undefined> {
    const repo = await github.repo(owner);
    if (repo === undefined || !repo.private || !(await github.hasMarker(owner, repo.branch))) return undefined;
    const { files } = await github.files(owner, repo.branch);
    const documents: BackupDocument[] = [];
    for (const file of files
      .filter(each => each.path.startsWith(`${BACKUP_PROJECTS_FOLDER}/`) && each.path.endsWith('.yaml'))
      .slice(0, BACKUP_MAX_PROJECTS)) {
      const document = readBackupDocument(await github.blob(owner, file.sha));
      if (document !== undefined) documents.push(document);
    }
    return { documents };
  }

  async #classify(documents: readonly BackupDocument[], _account: GitAccountId): Promise<BackupOffer['projects']> {
    const here = (await this.deps.projects()?.list()) ?? [];
    const home = this.deps.home();
    const out: BackupOffer['projects'] = [];
    for (const document of documents) {
      const { project } = document;
      const folder = expandPath(project.folder, home);
      const present = here.some(each => each.id === project.id || (folder !== undefined && each.path === folder));
      const state: 'here' | 'ready' | 'folder-missing' = present
        ? 'here'
        : folder !== undefined && (await this.deps.folderExists(folder))
          ? 'ready'
          : 'folder-missing';
      out.push({
        id: project.id,
        name: project.name,
        folder: project.folder,
        state,
        remotes: [
          ...new Set((project.repos ?? []).flatMap(repo => (repo.remote === undefined ? [] : [repo.remote]))),
        ].slice(0, BACKUP_MAX_REMOTES),
      });
    }
    return out;
  }

  /** Brings the named projects back: registers each whose folder exists, and lists the rest with the remote to clone. */
  async restore(
    id: GitAccountId,
    ownerAsked: string,
    ids: readonly string[],
    /** Told once per act that really happened, so the route records the SAME audit the projects routes do. */
    said: RestoreSaid = {},
  ): Promise<BackupRestoreAnswer> {
    const account = await this.#account(id);
    const api = this.deps.projects();
    if (api === undefined) throw new ApiError(503, 'projects are not available', GIT_ACCOUNT_CODES.invalidRequest);
    let found: { documents: readonly BackupDocument[] } | undefined;
    try {
      found = await this.#read(account, this.#githubFor(id), ownerAsked);
    } catch (error) {
      if (!(error instanceof BackupWait || error instanceof BackupFailure)) throw error;
    }
    if (found === undefined)
      throw new ApiError(404, 'no Ferretry backup was found for that owner', GIT_ACCOUNT_CODES.invalidRequest);
    const wanted = new Set(ids);
    const home = this.deps.home();
    const answer: BackupRestoreAnswer = { restored: [], skipped: [] };
    const restored: { id: string; name: string }[] = [];
    const skipped: BackupRestoreAnswer['skipped'][number][] = [];
    const registeredIds: string[] = [];
    const here = await api.list();
    for (const { project } of found.documents.filter(each => wanted.has(each.project.id))) {
      const remotes = [
        ...new Set((project.repos ?? []).flatMap(repo => (repo.remote === undefined ? [] : [repo.remote]))),
      ].slice(0, BACKUP_MAX_REMOTES);
      const skip = (reason: string) => skipped.push({ id: project.id, name: project.name, reason, remotes });
      const folder = expandPath(project.folder, home);
      if (folder === undefined || !(await this.deps.folderExists(folder))) {
        skip('folder not on this machine — clone first');
        continue;
      }
      // A project already on this machine is left exactly as it is: a restore never rewrites its accounts.
      if (here.some(each => each.id === project.id || each.path === folder)) {
        skip('already on this machine');
        continue;
      }
      const made = await api.register({ kind: 'existing-folder', path: folder, name: project.name });
      if (!made.ok) {
        skip(made.error.message.slice(0, 300));
        continue;
      }
      await said.registered?.(made.value.id);
      // The account that found the backup is linked: a backup holds only its own owner's account.
      const linkedTo = await api.setAccounts(made.value.id as ProjectId, [id as string]);
      if (!linkedTo.ok) {
        skip(`registered, but the account could not be linked: ${linkedTo.error.message.slice(0, 200)}`);
        continue;
      }
      await said.accountsChanged?.(made.value.id);
      restored.push({ id: project.id, name: project.name });
      if (made.value.id !== project.id) registeredIds.push(project.id);
    }
    // A restored project has a new id here: its old file leaves the backup, and the new one takes its place.
    if (registeredIds.length > 0)
      await this.#write(file => ({
        ...file,
        targets: file.targets.map(record =>
          same(record, id, ownerAsked) && record.enabled
            ? { ...record, removals: [...new Set([...record.removals, ...registeredIds.map(shortId)])].slice(-256) }
            : record,
        ),
      }));
    if (restored.length > 0) this.changed();
    return { ...answer, restored, skipped };
  }

  // ─── the file ───────────────────────────────────────────────────────────────────────────────────────────────────────

  async #account(id: GitAccountId): Promise<GitAccount> {
    const account = (await this.deps.accounts.list()).find(each => each.id === id);
    if (account === undefined) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
    return account;
  }

  async #file(): Promise<{ format: 1; targets: BackupTargetRecord[] }> {
    const read = await this.deps.state.read(GitBackupState);
    if (!read.ok) throw new ApiError(500, 'the backup file could not be read', 'store_damaged');
    return read.value === undefined ? EMPTY : { format: 1, targets: [...read.value.targets] };
  }

  async #write(
    change: (file: { format: 1; targets: BackupTargetRecord[] }) => { format: 1; targets: BackupTargetRecord[] },
  ): Promise<void> {
    const done = await this.deps.state.update(GitBackupState, current => {
      const next = change(
        current === undefined ? { format: 1, targets: [] } : { format: 1, targets: [...current.targets] },
      );
      return next;
    });
    if (!done.ok) throw new ApiError(500, 'the backup file could not be written', 'store_damaged');
  }

  /** Edits one target's record, making it (off) when it has none. */
  #edit(owner: string, account: GitAccountId, edit: (record: BackupTargetRecord) => BackupTargetRecord): Promise<void> {
    return this.#write(file => {
      const at = file.targets.findIndex(record => same(record, account, owner));
      const base: BackupTargetRecord = file.targets[at] ?? { account, owner, enabled: false, removals: [] };
      const next = edit(base);
      return {
        ...file,
        targets: at < 0 ? [...file.targets, next] : file.targets.map((each, index) => (index === at ? next : each)),
      };
    });
  }
}

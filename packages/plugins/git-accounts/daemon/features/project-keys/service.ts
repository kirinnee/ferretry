/**
 * A project's own SSH key (P7): made when a project gets an account, registered on that account at the host by its PUBLIC
 * half, used through an ssh-agent of its own, and removed when the project (or its link to the account) goes.
 *
 * ONE RULE DRIVES IT: `reconcile()` compares what the projects say they use (each project's linked accounts, each
 * repository's own account) with the keys on record, then, in this order, retries the deletions that are waiting, removes
 * every key nothing asks for any more (a project gone, an account unlinked or replaced) and only then makes the keys that are
 * missing. Removing first closes the old local capability before its replacement; remote deletion may finish later. It runs at boot,
 * on every project and account event, and when a launch finds no key; two runs never overlap. When Projects cannot answer
 * no active key is created or removed (an unreadable list is never read as "no projects"); durable cleanup still runs.
 *
 * The private half is sealed in `keys.json` under `<project id>:<account id>` and leaves it only on `ssh-add -`'s stdin.
 */
import { auditKind, type AuditDraft } from '@ferretry/core-gate/contract';
import type { SealedDocumentHandle, SealedName } from '@ferretry/core-vault/contract';
import { ApiError, type Log, type StatePort } from '@ferretry/kernel/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  GIT_ACCOUNT_AUDIT,
  GIT_ACCOUNT_CODES,
  type GitAccount,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
  type GitKeyKind,
  type GitPendingKeyDelete,
  type GitProjectKey,
  type GitProjectKeyProblem,
  type GitProjectKeysAnswer,
  type GitProjectKeysFile,
  GitProjectKeysState,
  isGpgKey,
  projectKeyName,
} from '../../../contract/index.ts';
import { forgeFor } from '../../forges/index.ts';
import type { AccountKit } from '../launch/environment.ts';
import type { AccountLocks } from '../../lib/account-locks.ts';
import { type AgentKey, agentKey } from '../ssh-keys/agent-key.ts';
import type { AgentSupervisor } from '../ssh-keys/agents.ts';
import { generateEd25519 } from '../ssh-keys/openssh.ts';

/** What the key features need from the account service: nothing that returns a token. */
export interface KeyAccounts {
  find(id: GitAccountId): Promise<GitAccount | undefined>;
  list(): Promise<readonly GitAccount[]>;
  api(id: GitAccountId, call: GitApiCall): Promise<GitApiAnswer>;
  recordKeys(id: GitAccountId, keys: GitAccount['keys']): Promise<void>;
}

export interface ProjectKeyDeps {
  readonly state: StatePort;
  /** `keys.json`: the one sealed document of private keys (a GPG key's entry is `<account id>:gpg`). */
  readonly sealed: SealedDocumentHandle;
  readonly agents: AgentSupervisor;
  readonly locks: AccountLocks;
  readonly accounts: KeyAccounts;
  /** The registered projects, or `undefined` when Projects cannot confirm any link. */
  readonly projects: () => Promise<readonly ProjectInfo[] | undefined>;
  readonly machineName: () => string;
  /** The instant, as an ISO text (the kernel clock). */
  readonly now: () => string;
  readonly log: Pick<Log, 'warn'>;
  readonly audit: (draft: AuditDraft) => Promise<void>;
  /**
   * Starts the ferret's signing-only socket (`SigningAgents.socketFor`) in front of the key's real agent. The boot warm
   * calls it for every key that can sign, so a ferret that outlived a restart finds its `SSH_AUTH_SOCK` answering again.
   */
  readonly signingSocket?: (account: GitAccountId, project: string, realSocket: string) => Promise<string>;
}

/** One key that should exist. */
interface Pair {
  readonly projectId: string;
  readonly projectName: string;
  readonly accountId: GitAccountId;
}

interface SealedKey {
  readonly privateKey: string;
  readonly publicKey: string;
  readonly fingerprint: string;
}

const refused = (message: string, status = 409): ApiError =>
  new ApiError(status, message, GIT_ACCOUNT_CODES.keyRefused);
const unavailable = (): ApiError =>
  new ApiError(503, 'the ssh-agent for this Git account could not be started', GIT_ACCOUNT_CODES.agentUnavailable);

/** A host key title: plain characters (no control character), the machine's name, then the project's name. */
export function titleFor(machine: string, project: string): string {
  const plain = (text: string) => text.replace(/\p{Cc}/gu, ' ').trim();
  const where = shortName(plain(machine) || 'machine');
  const name = shortName(plain(project) || 'project');
  return `Ferretry ${where} · ${name}`;
}

const shortName = (text: string): string => (text.length > 80 ? `${text.slice(0, 80)}…` : text);

/** The comment inside the key: ASCII only, a label for `ssh-add -l`. */
const commentFor = (machine: string): string =>
  `ferretry ${machine.replace(/[^\x21-\x7e]/gu, '-').slice(0, 60) || 'machine'}`;

const same = (a: { projectId: string; accountId: string }, b: { projectId: string; accountId: string }): boolean =>
  a.projectId === b.projectId && a.accountId === b.accountId;

function deletionsFor(key: GitProjectKey, since: string): GitPendingKeyDelete[] {
  return (['auth', 'signing'] as const)
    .filter(kind => !key.complete || (kind === 'auth' ? key.authKeyId : key.signingKeyId) !== undefined)
    .map(kind => ({
      projectId: key.projectId,
      accountId: key.accountId,
      kind,
      hostKeyId: kind === 'auth' ? key.authKeyId : key.signingKeyId,
      publicKey: key.publicKey,
      fingerprint: key.fingerprint,
      title: key.title,
      projectName: key.projectName,
      localClosed: false,
      since,
    }));
}

/** Every (project, account) pair the projects use: each linked account, and each repository's own account. */
function pairsOf(projects: readonly ProjectInfo[], exists: (account: string) => boolean): readonly Pair[] {
  const out: Pair[] = [];
  for (const project of projects) {
    const ids = [...(project.accounts ?? []), ...(project.repos ?? []).map(repo => repo.account)];
    for (const id of ids) {
      if (id === undefined || !exists(id)) continue;
      const pair = { projectId: project.id as string, projectName: project.name, accountId: id as GitAccountId };
      if (!out.some(known => same(known, pair))) out.push(pair);
    }
  }
  return out;
}

export class ProjectKeyService {
  #queue: Promise<unknown> = Promise.resolve();
  /** Why a key that should exist does not (in memory: the next run decides again). */
  #problems: GitProjectKeyProblem[] = [];

  constructor(private readonly deps: ProjectKeyDeps) {}

  // ─── what the screens read ────────────────────────────────────────────────────────────────────────────────────────

  async read(): Promise<GitProjectKeysAnswer> {
    const file = await this.#file();
    return { keys: [...file.keys], pending: [...file.pending], problems: [...this.#problems] };
  }

  // ─── the rule ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Brings the keys in line with the projects. Never throws; two calls never overlap (the second runs after the first). */
  reconcile(): Promise<void> {
    const run = this.#queue.then(
      () => this.#reconcile(),
      () => this.#reconcile(),
    );
    this.#queue = run.catch(() => undefined);
    return run.catch(() => {
      this.deps.log.warn('git-accounts: the project keys could not be brought up to date');
    });
  }

  async #reconcile(): Promise<void> {
    await this.#removeOrphans();
    const accounts = await this.deps.accounts.list();
    await this.#retryPending(accounts);
    const projects = await this.deps.projects();
    if (projects === undefined) return;
    const exists = (id: string) => accounts.some(account => account.id === id);
    const wanted = pairsOf(projects, exists);
    const file = await this.#file();
    // 1. Remove what nothing asks for any more, or never finished.
    for (const key of file.keys)
      if (key.complete !== true || !wanted.some(pair => same(pair, key))) await this.#retire(key);
    // 2. Make what is missing.
    const problems: GitProjectKeyProblem[] = [];
    const left = await this.#file();
    for (const pair of wanted) {
      if (left.keys.some(key => same(key, pair) && key.complete)) continue;
      try {
        await this.#create(pair);
      } catch (error) {
        const message = error instanceof ApiError ? error.message : 'the key could not be made';
        problems.push({
          projectId: pair.projectId as never,
          accountId: pair.accountId,
          message: message.slice(0, 300),
        });
        this.deps.log.warn('git-accounts: a project key could not be made', {
          project: pair.projectId,
          account: pair.accountId,
        });
      }
    }
    this.#problems = problems;
  }

  /** A missing account cannot prove deletion: keep its public recovery record until it reconnects. */
  async #retryPending(accounts: readonly GitAccount[]): Promise<void> {
    const waiting = (await this.#file()).pending;
    for (const entry of waiting) {
      const account = accounts.find(each => each.id === entry.accountId);
      await this.deps.locks.run(entry.accountId, () => this.#retryEntry(entry, account));
    }
  }

  async #linked(projectId: string, accountId: GitAccountId): Promise<boolean> {
    const projects = await this.deps.projects();
    return projects !== undefined && pairsOf(projects, () => true).some(pair => same(pair, { projectId, accountId }));
  }

  /** A crash must not strand a private half, even when its public record never landed. GPG entries belong elsewhere. */
  async #removeOrphans(): Promise<void> {
    for (const name of await this.deps.sealed.names()) {
      const match = /^([0-9a-f-]{36}):(.+)$/u.exec(name);
      if (match === null) continue;
      const projectId = match[1] as string;
      const accountId = match[2] as GitAccountId;
      await this.deps.locks.run(accountId, async () => {
        const file = await this.#file();
        if (file.keys.some(key => same(key, { projectId, accountId }))) return;
        await this.deps.agents.release(agentKey(projectId, accountId));
        await this.deps.sealed.delete(name);
      });
    }
  }

  // ─── making a key ─────────────────────────────────────────────────────────────────────────────────────────────────

  async #create(pair: Pair): Promise<void> {
    await this.deps.locks.run(pair.accountId, async () => {
      const account = await this.deps.accounts.find(pair.accountId);
      if (account === undefined) return;
      // The desired snapshot may be older than a slow deletion. Check authority inside the account lock, at issue time.
      if (!(await this.#linked(pair.projectId, pair.accountId))) return;
      const current = await this.#file();
      if (current.pending.some(entry => same(entry, pair) && !entry.localClosed)) return;
      if (current.keys.some(key => same(key, pair))) return;
      const forge = forgeFor(account.provider);
      const machine = this.deps.machineName();
      const title = titleFor(machine, pair.projectName);
      const made = generateEd25519(commentFor(machine));
      const name = projectKeyName(pair.projectId, pair.accountId) as SealedName;
      const sealed: SealedKey = {
        privateKey: made.privateKey,
        publicKey: made.publicKey,
        fingerprint: made.fingerprint,
      };
      // The record is written BEFORE anything is registered, so a death between the two leaves a visible, incomplete record
      // (the next run removes it and takes the registration off the host), never a key nobody knows about.
      let record: GitProjectKey = {
        projectId: pair.projectId as never,
        projectName: shortName(pair.projectName),
        accountId: pair.accountId,
        title,
        publicKey: made.publicKey as never,
        fingerprint: made.fingerprint as never,
        complete: false,
        createdAt: this.deps.now(),
      };
      try {
        await this.#edit(file => ({ ...file, keys: [...file.keys.filter(key => !same(key, pair)), record] }));
        await this.deps.sealed.put(name, JSON.stringify(sealed));
        const bare = made.publicKey.split(' ').slice(0, 2).join(' ');
        if (!(await this.#linked(pair.projectId, pair.accountId))) throw unavailable();
        const auth = await this.#register(account, forge.keyPaths.auth, title, bare);
        record = { ...record, authKeyId: auth };
        await this.#replace(record);
        // An account that signs with GPG keeps doing so: the project key only pushes.
        if (!isGpgKey(account.keys.signing)) {
          if (!(await this.#linked(pair.projectId, pair.accountId))) throw unavailable();
          const signing = await this.#register(account, forge.keyPaths.signing, title, bare);
          record = { ...record, signingKeyId: signing };
          await this.#replace(record);
        }
        if (!(await this.#linked(pair.projectId, pair.accountId))) throw unavailable();
        record = { ...record, complete: true };
        await this.#replace(record);
      } catch (error) {
        // Nothing half-made stays: what reached the host is taken off it (or kept to retry), and the private half goes.
        await this.#retireLocked(record, account);
        throw error;
      }
      await this.#record(GIT_ACCOUNT_AUDIT.projectKeyMade, pair.accountId, pair.projectId);
    });
  }

  async #register(account: GitAccount, path: string, title: string, key: string): Promise<string> {
    const answer = await this.deps.accounts.api(account.id, { method: 'POST', path, body: { title, key } });
    if (answer.status === 422) throw refused('GitHub refused the key (it may already be used by another account)');
    const id = (answer.body as { id?: unknown } | null | undefined)?.id;
    if (
      (answer.status !== 201 && answer.status !== 200) ||
      typeof id !== 'number' ||
      !Number.isSafeInteger(id) ||
      id < 1
    )
      throw new ApiError(502, `GitHub answered ${String(answer.status)}`, GIT_ACCOUNT_CODES.providerRefused);
    return String(id);
  }

  // ─── removing a key ───────────────────────────────────────────────────────────────────────────────────────────────

  #retire(key: GitProjectKey): Promise<void> {
    return this.deps.locks.run(key.accountId, async () => {
      await this.#retireLocked(key, await this.deps.accounts.find(key.accountId));
    });
  }

  /** Write ahead, close local use, then delete remotely. An offline host never keeps a usable local key alive. */
  async #retireLocked(key: GitProjectKey, account: GitAccount | undefined): Promise<void> {
    const waiting = deletionsFor(key, this.deps.now());
    // This atomic move also makes the key unavailable to every caller before any local or remote deletion.
    await this.#edit(file => ({
      ...file,
      keys: file.keys.filter(each => !same(each, key)),
      pending: [...file.pending.filter(each => !waiting.some(entry => sameDelete(entry, each))), ...waiting],
    }));
    for (const entry of waiting) await this.#retryEntry(entry, account);
    await this.#record(
      GIT_ACCOUNT_AUDIT.projectKeyRemoved,
      key.accountId,
      key.projectId,
      (await this.#file()).pending.some(entry => entry.fingerprint === key.fingerprint) ? 'failed' : 'succeeded',
    );
  }

  /** Caller holds the account lock. A retry never closes a replacement's agent. */
  async #closeLocal(entry: GitPendingKeyDelete): Promise<void> {
    const current = (await this.#file()).pending.find(each => sameDelete(each, entry));
    if (current === undefined) return;
    if (!current.localClosed) {
      await this.deps.agents.release(agentKey(entry.projectId, entry.accountId));
      await this.deps.sealed.delete(projectKeyName(entry.projectId, entry.accountId) as SealedName);
      await this.#edit(file => ({
        ...file,
        pending: file.pending.map(each =>
          each.fingerprint === entry.fingerprint && same(each, entry) ? { ...each, localClosed: true } : each,
        ),
      }));
    }
  }

  async #retryEntry(entry: GitPendingKeyDelete, account: GitAccount | undefined): Promise<void> {
    if (!(await this.#file()).pending.some(each => sameDelete(each, entry))) return;
    await this.#closeLocal(entry);
    if (account === undefined) return;
    const found =
      entry.hostKeyId === undefined
        ? await this.#find(account, forgeFor(account.provider).keyPaths[entry.kind], entry)
        : { complete: true as const, id: entry.hostKeyId };
    // An unsuccessful or truncated listing is indeterminate, never verified absence.
    if (!found.complete) return;
    if (found.id !== undefined) {
      await this.#edit(file => ({
        ...file,
        pending: file.pending.map(each => (sameDelete(each, entry) ? { ...each, hostKeyId: found.id } : each)),
      }));
      if (!(await this.#deleteRemote(account, entry.kind, found.id))) return;
    }
    await this.#edit(file => ({ ...file, pending: file.pending.filter(each => !sameDelete(each, entry)) }));
  }

  /** `true` when the registration is gone from the host (deleted, or it was already not there). */
  async #deleteRemote(account: GitAccount, kind: GitKeyKind, hostKeyId: string): Promise<boolean> {
    try {
      const answer = await this.deps.accounts.api(account.id, {
        method: 'DELETE',
        path: `${forgeFor(account.provider).keyPaths[kind]}/${hostKeyId}`,
      });
      return answer.status === 204 || answer.status === 404;
    } catch {
      return false;
    }
  }

  /** The host's id for a key whose record never learned it: the one listed under this public key (a few pages at most). */
  async #find(
    account: GitAccount,
    path: string,
    key: Pick<GitProjectKey, 'publicKey' | 'title'>,
  ): Promise<{ complete: boolean; id?: string }> {
    const bare = key.publicKey.split(' ').slice(0, 2).join(' ');
    try {
      for (let page = 1; page <= 5; page += 1) {
        const answer = await this.deps.accounts.api(account.id, {
          method: 'GET',
          path: `${path}?per_page=100&page=${page}`,
        });
        if (answer.status !== 200 || !Array.isArray(answer.body)) return { complete: false };
        for (const entry of answer.body as readonly unknown[]) {
          const listed = entry as { id?: unknown; key?: unknown; title?: unknown };
          if (typeof listed.key === 'string' && listed.key.split(' ').slice(0, 2).join(' ') === bare)
            return typeof listed.id === 'number' && Number.isSafeInteger(listed.id) && listed.id > 0
              ? { complete: true, id: String(listed.id) }
              : { complete: false };
        }
        if (answer.body.length < 100) return { complete: true };
      }
    } catch {
      return { complete: false };
    }
    return { complete: false };
  }

  /**
   * The account is going (its lock is HELD by the caller): every key of it stops and its private half goes; the host's
   * registrations are deleted with the token still available; unresolved titles come back for the account screen.
   */
  async detachAccount(id: GitAccountId): Promise<readonly string[]> {
    const file = await this.#file();
    const account = await this.deps.accounts.find(id);
    const waiting = file.keys.filter(each => each.accountId === id).flatMap(key => deletionsFor(key, this.deps.now()));
    // One durable write covers ALL keys before disconnect destroys the first local capability or the token.
    await this.#edit(next => ({
      ...next,
      keys: next.keys.filter(each => each.accountId !== id),
      pending: [...next.pending.filter(each => !waiting.some(entry => sameDelete(entry, each))), ...waiting],
    }));
    const pending = (await this.#file()).pending.filter(each => each.accountId === id);
    // Close all keys before the first remote call, including when the first DELETE never returns.
    for (const entry of pending) await this.#closeLocal(entry);
    for (const entry of pending) await this.#retryEntry(entry, account);
    // Records survive token removal. The account service reports these titles; a reconnect retries even unknown ids.
    return [...new Set((await this.#file()).pending.filter(each => each.accountId === id).map(entry => entry.title))];
  }

  // ─── using a key ──────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * What a ferret's launch is handed for this (account, project): `launchKit(account, project)`, the one function launch parts and the push check both call: its agent's socket and the files beside it (paths only).
   * A project that has the account but no key yet gets ONE attempt to make it; a key that still cannot be served is said
   * (503), never answered as "no key", which would let the launch fall back silently to the machine's own ssh identity.
   */
  async launchKit(accountId: GitAccountId, projectId: string): Promise<AccountKit> {
    let record = await this.#recordOf(projectId, accountId);
    if (record === undefined) {
      await this.reconcile();
      record = await this.#recordOf(projectId, accountId);
    }
    if (record === undefined) throw unavailable();
    return await this.deps.locks.run(accountId, async () => {
      if (!(await this.#linked(projectId, accountId)) || (await this.deps.accounts.find(accountId)) === undefined)
        throw unavailable();
      const found = await this.#recordOf(projectId, accountId);
      if (found === undefined) throw unavailable();
      const agent = agentKey(projectId, accountId);
      const socket = await this.#socket(agent, found);
      if (socket === undefined) throw unavailable();
      const kit = {
        socket,
        publicKeyFile: await this.deps.agents.publicKeyFile(agent, found.publicKey),
        knownHosts: await this.deps.agents.knownHostsFile(),
        auth: true,
        signing: found.signingKeyId !== undefined,
      };
      if (!(await this.#linked(projectId, accountId))) throw unavailable();
      return kit;
    });
  }

  /** The socket of a project key's agent (`GitAccountsApi.agentSocket`); `undefined` when there is no such key. */
  async agentSocket(accountId: GitAccountId, projectId: string): Promise<string | undefined> {
    return await this.deps.locks.run(accountId, async () => {
      if (!(await this.#linked(projectId, accountId)) || (await this.deps.accounts.find(accountId)) === undefined)
        return undefined;
      const record = await this.#recordOf(projectId, accountId);
      if (record === undefined) return undefined;
      const socket = await this.#socket(agentKey(projectId, accountId), record);
      return (await this.#linked(projectId, accountId)) ? socket : undefined;
    });
  }

  /** Whether the project has a finished key on this account (what a launch may rely on). */
  async has(projectId: string, accountId: GitAccountId): Promise<boolean> {
    return (await this.#linked(projectId, accountId)) && (await this.#recordOf(projectId, accountId)) !== undefined;
  }

  /**
   * At boot: reconcile, then every finished key gets its agent back at its own path, and a key that signs gets its
   * signing-only socket back at its stable path, so a ferret that outlived a daemon restart finds its `SSH_AUTH_SOCK`
   * answering where it left it (its `git commit` keeps signing). One that cannot start is skipped, said in the log.
   */
  async warm(): Promise<void> {
    await this.reconcile();
    for (const key of (await this.#file()).keys.filter(each => each.complete)) {
      const at = { project: key.projectId, account: key.accountId };
      const kit = await this.launchKit(key.accountId, key.projectId).catch(() => undefined);
      if (kit === undefined) {
        this.deps.log.warn('git-accounts: a project key agent was not brought back at boot', at);
        continue;
      }
      // The agent is back; only its signing-only socket failed, and the warning says exactly that.
      if (!kit.signing) continue;
      try {
        await this.deps.signingSocket?.(key.accountId, key.projectId, kit.socket);
      } catch {
        this.deps.log.warn('git-accounts: a project key signing socket was not brought back at boot', at);
      }
    }
  }

  #socket(agent: AgentKey, record: GitProjectKey): Promise<string | undefined> {
    return this.deps.agents.socketFor(agent, async () => {
      const text = await this.deps.sealed.get(projectKeyName(record.projectId, record.accountId) as SealedName);
      if (text === undefined) return undefined;
      try {
        const value = JSON.parse(text) as Partial<SealedKey>;
        return typeof value.privateKey === 'string' ? value.privateKey : undefined;
      } catch {
        return undefined;
      }
    });
  }

  // ─── the file ─────────────────────────────────────────────────────────────────────────────────────────────────────

  async #recordOf(projectId: string, accountId: GitAccountId): Promise<GitProjectKey | undefined> {
    return (await this.#file()).keys.find(key => same(key, { projectId, accountId }) && key.complete);
  }

  async #file(): Promise<GitProjectKeysFile> {
    const read = await this.deps.state.read(GitProjectKeysState);
    if (!read.ok) throw new ApiError(500, 'the project keys file could not be read', 'store_damaged');
    return read.value ?? { format: 1, keys: [], pending: [] };
  }

  async #edit(change: (file: GitProjectKeysFile) => GitProjectKeysFile): Promise<void> {
    const done = await this.deps.state.update(GitProjectKeysState, current =>
      change(current ?? { format: 1, keys: [], pending: [] }),
    );
    if (!done.ok) throw new ApiError(500, 'the project keys file could not be written', 'store_damaged');
  }

  #replace(record: GitProjectKey): Promise<void> {
    return this.#edit(file => ({ ...file, keys: file.keys.map(key => (same(key, record) ? record : key)) }));
  }

  async #record(
    kind: string,
    account: string,
    project: string,
    outcome: 'succeeded' | 'failed' = 'succeeded',
  ): Promise<void> {
    await this.deps
      .audit({
        event: auditKind(kind),
        actor: { kind: 'host' },
        subject: account,
        outcome,
        detail: { project },
      })
      .catch(() => undefined);
  }
}

const sameDelete = (a: GitPendingKeyDelete, b: GitPendingKeyDelete): boolean =>
  same(a, b) && a.kind === b.kind && a.fingerprint === b.fingerprint;

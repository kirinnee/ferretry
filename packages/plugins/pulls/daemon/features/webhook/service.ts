import type { Log, StatePort } from '@ferretry/kernel/contract';
import type { SealedDocumentHandle } from '@ferretry/core-vault/contract';
import { SealedNameSchema } from '@ferretry/core-vault/contract';
import type { GitAccount, GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  EMPTY_WEBHOOKS,
  type HookRecord,
  NO_TUNNEL_SENTENCE,
  PULLS_CODES,
  type RetiringHook,
  WEBHOOK_PATH,
  WEBHOOK_SCOPES,
  MAX_WEBHOOK_REPOS,
  WEBHOOK_STATE,
  WEBHOOK_SUBSCRIBED,
  type WebhookFile,
  type WebhookOverview,
  type WebhookRepoStatus,
} from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { reposOf } from '../watch/repos.ts';

export interface WebhookDeps {
  readonly state: StatePort;
  readonly sealed: SealedDocumentHandle;
  readonly github: Pick<GithubClient, 'write'>;
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  readonly accounts: () => Promise<readonly GitAccount[]>;
  /** The built-in tunnel's origin (`https://host`), or `undefined` while there is none. Read at every use. */
  readonly tunnelOrigin: () => string | undefined;
  readonly randomHex: (bytes: number) => string;
  readonly log: Log;
}

/** Retries (2 minutes apart) of a delete the account could not carry before the record is dropped: about a day. */
const REFUSED_TRIES = 720;
const sealedName = (hookId: string) => SealedNameSchema.parse(`hook:${hookId}`);
const same = (a: { owner: string; repo: string }, b: { owner: string; repo: string }): boolean =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();

/**
 * Registers, moves and removes the hooks Ferretry made on GitHub. Every change to the file is serialised. A hook that must
 * go from GitHub is written down FIRST (`retiring`) and removed after, so a failure is retried by the job and never lost.
 */
export class WebhookService {
  #tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: WebhookDeps) {}

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work);
    this.#tail = run.catch(() => undefined);
    return run;
  }

  async #read(): Promise<WebhookFile> {
    const read = await this.deps.state.read(WEBHOOK_STATE);
    if (!read.ok) throw new Error('webhooks.json is not a document this daemon can read');
    return read.value ?? EMPTY_WEBHOOKS;
  }

  #write(file: WebhookFile): Promise<unknown> {
    return this.deps.state.write(WEBHOOK_STATE, file);
  }

  async hookOf(hookId: string): Promise<HookRecord | undefined> {
    return (await this.#read().catch(() => EMPTY_WEBHOOKS)).hooks.find(hook => hook.hookId === hookId);
  }

  async secretOf(hookId: string): Promise<string | undefined> {
    return await this.deps.sealed.get(sealedName(hookId)).catch(() => undefined);
  }

  #url(origin: string, hookId: string): string {
    return `${origin}${WEBHOOK_PATH}?h=${hookId}`;
  }

  // ─── what a person sees ─────────────────────────────────────────────────────────────────────────────────────────

  async overview(): Promise<WebhookOverview> {
    const [file, projects, accounts] = await Promise.all([this.#read(), this.deps.projects(), this.deps.accounts()]);
    const reachable = this.deps.tunnelOrigin() !== undefined;
    const repos: WebhookRepoStatus[] = [];
    for (const project of projects)
      for (const ref of reposOf(project, accounts)) {
        const target = { owner: ref.repo.owner, repo: ref.repo.name };
        const on = file.hooks.find(hook => hook.project === project.id && same(hook, target));
        const base = { project: project.id, ...target };
        if (on?.githubHookId !== undefined)
          repos.push({ ...base, state: 'on', message: 'Instant updates are on for this repository.' });
        else if (!reachable) repos.push({ ...base, state: 'needs_tunnel', message: NO_TUNNEL_SENTENCE });
        else if (ref.account === undefined)
          repos.push({ ...base, state: 'off', message: 'Link a GitHub account to this project first.' });
        else if (!hasHookScope(ref.account))
          repos.push({
            ...base,
            state: 'needs_scope',
            message:
              'Instant updates need permission to manage webhooks. Reconnect the account to give it; that is a wider consent.',
          });
        else repos.push({ ...base, state: 'off', message: 'Instant updates are off; polling still works.' });
      }
    const listed = repos.slice(0, MAX_WEBHOOK_REPOS);
    return {
      reachable,
      message: reachable ? 'Instant updates can be turned on per repository.' : NO_TUNNEL_SENTENCE,
      repos: listed,
      ...(repos.length > listed.length ? { notListed: repos.length - listed.length } : {}),
    };
  }

  // ─── the switch ─────────────────────────────────────────────────────────────────────────────────────────────────

  async enable(projectId: string, owner: string, repo: string): Promise<WebhookRepoStatus> {
    return await this.#serial(async () => {
      const base = { project: projectId, owner, repo };
      const say = (state: WebhookRepoStatus['state'], message: string): WebhookRepoStatus => ({
        ...base,
        state,
        message,
      });
      const origin = this.deps.tunnelOrigin();
      if (origin === undefined) return say('needs_tunnel', NO_TUNNEL_SENTENCE);
      const [projects, accounts, file] = await Promise.all([this.deps.projects(), this.deps.accounts(), this.#read()]);
      const project = projects.find(candidate => candidate.id === projectId);
      const ref =
        project === undefined
          ? undefined
          : reposOf(project, accounts).find(r => same({ owner: r.repo.owner, repo: r.repo.name }, base));
      if (ref === undefined) return say('off', 'That repository is not part of this project.');
      if (ref.account === undefined) return say('off', 'Link a GitHub account to this project first.');
      if (!hasHookScope(ref.account))
        return say(
          'needs_scope',
          'Instant updates need permission to manage webhooks. Reconnect the account to give it; that is a wider consent.',
        );
      if (file.hooks.some(hook => hook.project === projectId && same(hook, base) && hook.githubHookId !== undefined))
        return say('on', 'Instant updates are on for this repository.');

      const hookId = this.deps.randomHex(16);
      const secret = this.deps.randomHex(32);
      // The secret is sealed BEFORE GitHub hears of the hook, so no delivery can arrive that cannot be checked.
      try {
        await this.deps.sealed.put(sealedName(hookId), secret);
      } catch {
        return say(
          'failed',
          'This machine cannot keep the signing secret, so instant updates stay off. Polling still works.',
        );
      }
      const url = this.#url(origin, hookId);
      const record: HookRecord = { hookId, project: projectId, owner, repo, account: ref.account.id, url };
      await this.#write({ ...file, hooks: [...file.hooks, record] });
      const outcome = await this.deps.github.write(ref.account.id, 'rest', {
        path: `/repos/${owner}/${repo}/hooks`,
        body: {
          name: 'web',
          active: true,
          events: WEBHOOK_SUBSCRIBED,
          config: { url, content_type: 'json', secret, insecure_ssl: '0' },
        },
      });
      const created = outcome.kind === 'answered' && outcome.status === 201 ? idOf(outcome.body) : undefined;
      if (created !== undefined) {
        const next = await this.#read();
        await this.#write({
          ...next,
          hooks: next.hooks.map(hook => (hook.hookId === hookId ? { ...hook, githubHookId: created } : hook)),
        });
        return say('on', 'Instant updates are on for this repository.');
      }
      // Nothing was made (or we cannot tell): drop our half. A maybe-made hook is left to GitHub's own page, never guessed at.
      await this.#forget(hookId);
      if (outcome.kind === 'answered' && (outcome.status === 403 || outcome.status === 404))
        return say(
          'needs_admin',
          'GitHub says this account is not an admin of that repository, so it cannot add a webhook.',
        );
      return say('failed', 'GitHub did not add the webhook. Polling still works; try again later.');
    });
  }

  async disable(projectId: string, owner: string, repo: string): Promise<WebhookRepoStatus> {
    await this.#serial(async () => {
      const file = await this.#read();
      const gone = file.hooks.filter(hook => hook.project === projectId && same(hook, { owner, repo }));
      await this.#retire(file, gone);
    });
    await this.drain();
    return {
      project: projectId,
      owner,
      repo,
      state: 'off',
      message: 'Instant updates are off; polling still works.',
    };
  }

  /** A project or an account went: every hook it held is retired (written down, then removed from GitHub). */
  async retireWhere(match: (hook: HookRecord) => boolean): Promise<void> {
    await this.#serial(async () => {
      const file = await this.#read();
      await this.#retire(file, file.hooks.filter(match));
    });
    await this.drain();
  }

  /**
   * A project's repository list changed (a scan, a move, a repository added or removed): every hook whose repository is no
   * longer one of its project's comes down, so no hook outlives the repository that asked for it. A project the list does
   * not name is left to the removal event; an unreadable list retires nothing. A project that holds a repository whose remote
   * was not read (a scan that could not read its git config records it with no `remote`) retires nothing either: that
   * repository may be the one a hook belongs to, and a repository that is present is not gone.
   */
  async retireUnlisted(): Promise<void> {
    const [projects, accounts] = await Promise.all([this.deps.projects(), this.deps.accounts()]);
    const held = new Map(
      projects
        .filter(project => (project.repos ?? []).every(repo => repo.remote !== undefined))
        .map(project => [project.id as string, reposOf(project, accounts).map(ref => ref.repo)] as const),
    );
    await this.retireWhere(hook => {
      const repos = held.get(hook.project);
      return repos !== undefined && !repos.some(repo => same({ owner: repo.owner, repo: repo.name }, hook));
    });
  }

  /**
   * An account is being disconnected and its token still exists: its hooks come down NOW. Returns the hooks GitHub would not
   * delete (named with where to delete them), which the disconnect tells the person. Their records stay and are retried.
   */
  async retireAccount(id: GitAccountId): Promise<readonly string[]> {
    await this.retireWhere(hook => hook.account === id);
    const file = await this.#read();
    return file.retiring
      .filter(hook => hook.account === id)
      .map(hook => `webhook github.com/${hook.owner}/${hook.repo}/settings/hooks`);
  }

  async #retire(file: WebhookFile, gone: readonly HookRecord[]): Promise<void> {
    if (gone.length === 0) return;
    const ids = new Set(gone.map(hook => hook.hookId));
    const retiring: RetiringHook[] = [
      ...file.retiring,
      ...gone.map(hook => ({
        hookId: hook.hookId,
        owner: hook.owner,
        repo: hook.repo,
        account: hook.account,
        ...(hook.githubHookId === undefined ? {} : { githubHookId: hook.githubHookId }),
        attempts: 0,
      })),
    ];
    await this.#write({ ...file, hooks: file.hooks.filter(hook => !ids.has(hook.hookId)), retiring });
    for (const hook of gone) await this.deps.sealed.delete(sealedName(hook.hookId));
  }

  async #forget(hookId: string): Promise<void> {
    const file = await this.#read();
    await this.#write({ ...file, hooks: file.hooks.filter(hook => hook.hookId !== hookId) });
    await this.deps.sealed.delete(sealedName(hookId));
  }

  // ─── the job ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Removes retired hooks from GitHub (a retry of what failed) and moves hooks whose public address changed. */
  async drain(): Promise<void> {
    await this.#serial(async () => {
      const file = await this.#read();
      const kept: RetiringHook[] = [];
      for (const hook of file.retiring) {
        if (hook.githubHookId === undefined) continue; // GitHub never confirmed it existed: nothing to remove.
        const outcome = await this.deps.github.write(hook.account as GitAccountId, 'rest', {
          method: 'DELETE',
          path: `/repos/${hook.owner}/${hook.repo}/hooks/${String(hook.githubHookId)}`,
        });
        // `unsent` + refused: the account or its token is not there right now (a locked vault, a disconnected account that
        // may be connected again: the same GitHub user reuses its id). It is kept and retried for about a day, then dropped;
        // the hook is inert meanwhile (its secret is deleted) and a disconnect named it for the person.
        const done =
          (outcome.kind === 'answered' && (outcome.status === 204 || outcome.status === 404)) ||
          (outcome.kind === 'unsent' && outcome.failure.code === PULLS_CODES.refused && hook.attempts >= REFUSED_TRIES);
        if (!done) kept.push({ ...hook, attempts: Math.min(1000, hook.attempts + 1) });
      }
      const now = await this.#read();
      if (kept.length !== now.retiring.length || kept.some((hook, i) => hook.attempts !== now.retiring[i]?.attempts))
        await this.#write({ ...now, retiring: kept });
    });
    await this.#moveUrls();
  }

  async #moveUrls(): Promise<void> {
    await this.#serial(async () => {
      const origin = this.deps.tunnelOrigin();
      if (origin === undefined) return;
      const file = await this.#read();
      let changed = false;
      const hooks: HookRecord[] = [];
      for (const hook of file.hooks) {
        const url = this.#url(origin, hook.hookId);
        const secret = await this.secretOf(hook.hookId);
        if (hook.githubHookId === undefined || hook.url === url || secret === undefined) {
          hooks.push(hook);
          continue;
        }
        const outcome = await this.deps.github.write(hook.account as GitAccountId, 'rest', {
          method: 'PATCH',
          path: `/repos/${hook.owner}/${hook.repo}/hooks/${String(hook.githubHookId)}`,
          body: { config: { url, content_type: 'json', secret, insecure_ssl: '0' } },
        });
        if (outcome.kind === 'answered' && outcome.status === 200) {
          hooks.push({ ...hook, url });
          changed = true;
        } else hooks.push(hook);
      }
      if (changed) await this.#write({ ...file, hooks });
    });
  }
}

function hasHookScope(account: GitAccount): boolean {
  return account.scopes.some(scope => (WEBHOOK_SCOPES as readonly string[]).includes(scope));
}

function idOf(body: unknown): number | undefined {
  const id = typeof body === 'object' && body !== null ? (body as { id?: unknown }).id : undefined;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/**
 * The account book: who is connected (in the clear, `accounts.json`) and each account's token (sealed, `tokens.json`).
 * `token()` is the one place a token is read; it is handed to nothing but `GitAccountsService.api` and the device flow's
 * first look at "who am I", which put it on a request to the provider's API and let it go.
 */
import type { StatePort } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { SealedDocumentHandle, SealedName } from '@ferretry/core-vault/contract';
import {
  GIT_ACCOUNT_CODES,
  GitAccountsState,
  type GitAccount,
  type GitAccountId,
  type GitAccountKeys,
  type GitConnectedBy,
  type GitProvider,
} from '../../contract/index.ts';
import { AccountLocks } from './account-locks.ts';
import { type Credential, openCredential, sealCredential } from './credential.ts';

export interface AccountFacts {
  readonly id: GitAccountId;
  readonly provider: GitProvider;
  readonly host: string;
  readonly hostUserId: string;
  readonly login: string;
  readonly name?: string;
  readonly avatarUrl?: string;
  readonly scopes: readonly string[];
  /** How it was connected; recorded so the screen can say how. */
  readonly connectedBy?: GitConnectedBy;
}

export class AccountBook {
  constructor(
    private readonly state: StatePort,
    private readonly tokens: SealedDocumentHandle,
    private readonly now: () => string,
    private readonly locks = new AccountLocks(),
  ) {}

  async list(): Promise<readonly GitAccount[]> {
    const read = await this.state.read(GitAccountsState);
    if (!read.ok) throw new ApiError(500, 'the Git accounts file could not be read', 'store_damaged');
    return read.value?.accounts ?? [];
  }

  async find(id: GitAccountId): Promise<GitAccount | undefined> {
    return (await this.list()).find(account => account.id === id);
  }

  /** Adds an account, or, for one already connected, replaces its token and facts and keeps its keys and date. */
  /**
   * `keepExisting`: an account already filed is refused (409 `already_connected`), decided INSIDE the lock so two connects
   * of one user cannot both pass the check.
   */
  upsert(
    facts: AccountFacts,
    token: string | Credential,
    options: { readonly keepExisting?: boolean } = {},
  ): Promise<GitAccount> {
    return this.locks.run(facts.id, () => this.#upsertLocked(facts, token, options.keepExisting === true));
  }

  async #upsertLocked(facts: AccountFacts, token: string | Credential, keepExisting: boolean): Promise<GitAccount> {
    const account = await this.find(facts.id);
    if (keepExisting && account !== undefined)
      throw new ApiError(
        409,
        `@${account.login} is already connected${account.connectedBy === 'token' ? ' with a token' : ' by sign-in'}. Replace it to use this token instead.`,
        GIT_ACCOUNT_CODES.alreadyConnected,
      );
    if (account?.keys.signing?.format === 'gpg' && !facts.scopes.includes('admin:gpg_key'))
      throw new ApiError(
        409,
        'this account has a GPG key; reconnect with GPG consent or remove its signing key first',
        GIT_ACCOUNT_CODES.keyRefused,
      );
    const name = facts.id as SealedName;
    const before = await this.tokens.get(name);
    await this.tokens.put(name, sealCredential(typeof token === 'string' ? { access: token } : token));
    try {
      return await this.#record(facts);
    } catch (error) {
      // The record did not land: put the sealed entry back as it was (an old token) or remove it (a new account), so
      // no token is left that nothing names.
      await (before === undefined ? this.tokens.delete(name) : this.tokens.put(name, before)).catch(() => undefined);
      throw error;
    }
  }

  async #record(facts: AccountFacts): Promise<GitAccount> {
    let stored: GitAccount | undefined;
    const done = await this.state.update(GitAccountsState, current => {
      const accounts = current?.accounts ?? [];
      const before = accounts.find(account => account.id === facts.id);
      stored = {
        id: facts.id,
        provider: facts.provider,
        host: facts.host,
        hostUserId: facts.hostUserId,
        login: facts.login,
        ...(facts.name === undefined ? {} : { name: facts.name }),
        ...(facts.avatarUrl === undefined ? {} : { avatarUrl: facts.avatarUrl }),
        scopes: [...facts.scopes],
        ...(facts.connectedBy === undefined ? {} : { connectedBy: facts.connectedBy }),
        keys: before?.keys ?? {},
        createdAt: before?.createdAt ?? this.now(),
      };
      const kept = accounts.filter(account => account.id !== facts.id);
      return { format: 1 as const, accounts: [...kept, stored] };
    });
    if (!done.ok || stored === undefined)
      throw new ApiError(500, 'the Git accounts file could not be written', 'store_damaged');
    return stored;
  }

  async recordKeys(id: GitAccountId, keys: GitAccountKeys): Promise<void> {
    let found = false;
    const done = await this.state.update(GitAccountsState, current => {
      const accounts = (current?.accounts ?? []).map(account => {
        if (account.id !== id) return account;
        found = true;
        return { ...account, keys };
      });
      return { format: 1 as const, accounts };
    });
    if (!done.ok) throw new ApiError(500, 'the Git accounts file could not be written', 'store_damaged');
    if (!found) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
  }

  /** GitHub refused this account: kept with the instant of the first refusal. */
  async markSignedOut(id: GitAccountId, at: string): Promise<void> {
    await this.#change(id, account =>
      account.signedOut === undefined ? { ...account, signedOut: { at, told: false } } : account,
    );
  }

  async markSignedOutTold(id: GitAccountId): Promise<void> {
    await this.#change(id, account =>
      account.signedOut === undefined ? account : { ...account, signedOut: { ...account.signedOut, told: true } },
    );
  }

  async markSignedIn(id: GitAccountId): Promise<void> {
    await this.#change(id, ({ signedOut: _over, ...account }) => account);
  }

  /** Rewrites one account's record; an account that is gone is left alone. */
  async #change(id: GitAccountId, change: (account: GitAccount) => GitAccount): Promise<void> {
    const done = await this.state.update(GitAccountsState, current => ({
      format: 1 as const,
      accounts: (current?.accounts ?? []).map(account => (account.id === id ? change(account) : account)),
    }));
    if (!done.ok) throw new ApiError(500, 'the Git accounts file could not be written', 'store_damaged');
  }

  /** The token, for the one caller that puts it on a request to the provider's API. Never returned from a route. */
  async token(id: GitAccountId): Promise<string | undefined> {
    return (await this.credential(id))?.access;
  }

  /** The sealed credential whole (the access key and, when there is one, the renewal key and the instants both end). Never returned from a route. */
  async credential(id: GitAccountId): Promise<Credential | undefined> {
    const sealed = await this.tokens.get(id as SealedName);
    return sealed === undefined ? undefined : openCredential(sealed);
  }

  /**
   * Replaces the credential of an account that is still on the renewal key `from`, in ONE write of both halves. A person who signed in
   * again meanwhile (or an account removed) holds another pair: that one stands and `superseded` is answered.
   */
  async swap(id: GitAccountId, from: string, next: Credential): Promise<'swapped' | 'superseded'> {
    const current = await this.credential(id);
    // An account removed in this very moment leaves nothing to write under (its record is looked at right before the write).
    if (current?.refresh !== from || (await this.find(id)) === undefined) return 'superseded';
    await this.tokens.put(id as SealedName, sealCredential(next));
    return 'swapped';
  }

  /** Forgets the sealed token first, then the record: a record with no token is harmless, a token with no record is not. */
  async forget(id: GitAccountId): Promise<void> {
    await this.tokens.delete(id as SealedName);
    const done = await this.state.update(GitAccountsState, current => ({
      format: 1 as const,
      accounts: (current?.accounts ?? []).filter(account => account.id !== id),
    }));
    if (!done.ok) throw new ApiError(500, 'the Git accounts file could not be written', 'store_damaged');
  }
}

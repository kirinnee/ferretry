/**
 * Renewing a key that ends ("Expiring access tokens": an OAuth app's key lives 8 hours and comes with a refresh key). One place hands the key
 * out (`fresh`) and one place renews (`renew`):
 * - ONE renewal at a time for each account: twenty callers at once share it, because the refresh key counts ONCE;
 * - the new pair is written in ONE sealed write BEFORE anybody gets the new key; a write that fails is a refused renewal (the old pair is dead at
 *   GitHub the moment it answered), said as "sign in again";
 * - only `bad_refresh_token` is the end of the sign-in: no answer, an outage or anything else says nothing, and the old pair is tried again later;
 * - a classic key (no refresh key) is left as it is. No client secret is used: the device flow has none, and none is needed to renew.
 */
import { z } from 'zod';
import type { GitAccountId, GitProvider } from '../../contract/index.ts';
import { forgeFor } from '../forges/index.ts';
import type { AccountBook } from './accounts.ts';
import type { Credential } from './credential.ts';
import type { GithubHttp, GithubResponse } from './github-http.ts';

const TEN_MINUTES_MS = 10 * 60_000;

const RefreshAnswer = z.object({
  access_token: z.string().min(1).max(1024).optional(),
  refresh_token: z.string().min(1).max(1024).optional(),
  expires_in: z.number().int().positive().optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
  error: z.string().max(100).optional(),
});

/**
 * What a renewal came to: `none` there was no refresh key to use; `refused` the sign-in is over (sign in again); `unreachable` GitHub gave no
 * answer (or a 5xx, a 429): nothing is known; `unknown` GitHub ANSWERED with another error (a client id changed since the sign-in, an app
 * that was deleted): the pair cannot be used and the caller has to look at the key itself.
 */
export type Renewed =
  | { readonly kind: 'renewed'; readonly access: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'unreachable' }
  | { readonly kind: 'unknown' };

export interface TokenRenewalDeps {
  readonly http: GithubHttp;
  readonly book: Pick<AccountBook, 'credential' | 'swap'>;
  /** The OAuth app's client id for a provider, from this machine's settings. */
  readonly clientId: (provider: GitProvider) => string;
  readonly nowMs: () => number;
}

/** The time before the end at which a key is renewed: the smaller of ten minutes and a tenth of the key's life (a 120 s key at 108 s). */
export const renewBefore = (lifeMs: number | undefined): number =>
  lifeMs === undefined ? TEN_MINUTES_MS : Math.min(TEN_MINUTES_MS, Math.floor(lifeMs / 10));

/** What a person may be told about the end of an account's key, from the sealed entry alone: Ferretry renews it, or it has no end date. Nothing else is told. */
export type KeyEnds = 'renews' | 'never';

export class TokenRenewal {
  readonly #flights = new Map<GitAccountId, Promise<Renewed>>();
  /** The refresh key GitHub refused for each account: not asked with again until the pair changes. */
  readonly #dead = new Map<GitAccountId, string>();
  #renewed: (id: GitAccountId) => void = () => undefined;

  constructor(private readonly deps: TokenRenewalDeps) {}

  /**
   * Waits for the renewals on their way, at most `waitMs` (an ordinary stop: every update is one). A renewal writes both halves of the new pair before
   * it ends, so when this returns the pair is down. A renewal that takes longer is left to its own end, as before.
   */
  async quiet(waitMs: number, after: (ms: number, fn: () => void) => () => void): Promise<void> {
    const running = [...this.#flights.values()];
    if (running.length === 0) return;
    let cancel: () => void = () => undefined;
    const late = new Promise<void>(resolve => {
      cancel = after(waitMs, resolve);
    });
    await Promise.race([Promise.allSettled(running).then(() => undefined), late]);
    cancel();
  }

  /**
   * What the sealed entry says about the key's end, asking nobody (a read of the vault, nothing sent to GitHub). `renews`: a renewal key is held that GitHub
   * has not refused and has not ended. `never`: the sign-in's answer carried no end and no renewal key. Anything else (a token typed by hand, a key stored
   * before this was recorded, a refused or ended renewal key, no entry) is not known, so nothing is said.
   */
  async keyEnds(id: GitAccountId): Promise<KeyEnds | undefined> {
    const credential = await this.deps.book.credential(id).catch(() => undefined);
    if (credential === undefined) return undefined;
    if (credential.refresh !== undefined) {
      if (this.#dead.get(id) === credential.refresh) return undefined;
      if (credential.refreshEndsAt !== undefined && credential.refreshEndsAt <= this.deps.nowMs()) return undefined;
      return 'renews';
    }
    return credential.noEnd === true ? 'never' : undefined;
  }

  /** Told after each renewal that was written: the token this account is on has moved. */
  watch(renewed: (id: GitAccountId) => void): void {
    this.#renewed = renewed;
  }

  /** The key to use now: renewed first when it ends soon; the key as it is when it does not, has no renewal key, or could not be renewed. */
  async fresh(id: GitAccountId, provider: GitProvider): Promise<string | undefined> {
    const credential = await this.deps.book.credential(id);
    if (credential === undefined) return undefined;
    if (credential.refresh === undefined || credential.accessEndsAt === undefined) return credential.access;
    if (credential.accessEndsAt - renewBefore(credential.lifeMs) > this.deps.nowMs()) return credential.access;
    const renewed = await this.renew(id, provider, credential.refresh);
    return renewed.kind === 'renewed' ? renewed.access : credential.access;
  }

  /**
   * One renewal at a time for the account: a caller that comes while one is out waits for that one. `seen` is the refresh key the caller read: when
   * another stands now (a renewal ended between its read and its call) the stored key is answered and the new pair is not renewed again.
   */
  renew(id: GitAccountId, provider: GitProvider, seen?: string): Promise<Renewed> {
    const running = this.#flights.get(id);
    if (running !== undefined) return running;
    const flight = this.#renew(id, provider, seen).finally(() => this.#flights.delete(id));
    this.#flights.set(id, flight);
    return flight;
  }

  async #renew(id: GitAccountId, provider: GitProvider, seen: string | undefined): Promise<Renewed> {
    const before = await this.deps.book.credential(id).catch(() => undefined);
    if (before?.refresh === undefined) return { kind: 'none' };
    if (seen !== undefined && before.refresh !== seen) return { kind: 'renewed', access: before.access };
    if (this.#dead.get(id) === before.refresh) return { kind: 'refused' };
    let response: GithubResponse;
    try {
      response = await this.deps.http.request({
        method: 'POST',
        url: forgeFor(provider).accessTokenUrl,
        form: {
          client_id: this.deps.clientId(provider),
          grant_type: 'refresh_token',
          refresh_token: before.refresh,
        },
      });
    } catch {
      return { kind: 'unreachable' };
    }
    // No answer, a 5xx, a 429 and a 200 nobody can read say nothing. Every other refusal GitHub ANSWERS (even a 404 page for a client id it does not
    // know) means this pair cannot be used: the caller has to look at the key itself.
    if (response.status === 429 || response.status >= 500) return { kind: 'unreachable' };
    const parsed = RefreshAnswer.safeParse(response.body);
    if (!parsed.success || parsed.data.access_token === undefined) {
      if (parsed.success && parsed.data.error === 'bad_refresh_token') {
        this.#dead.set(id, before.refresh);
        return { kind: 'refused' };
      }
      if (response.status >= 400 || (parsed.success && parsed.data.error !== undefined)) return { kind: 'unknown' };
      return { kind: 'unreachable' };
    }
    const answer = parsed.data;
    const accessToken = answer.access_token;
    if (accessToken === undefined) return { kind: 'unreachable' };
    const now = this.deps.nowMs();
    const next: Credential = {
      access: accessToken,
      ...(answer.refresh_token === undefined ? {} : { refresh: answer.refresh_token }),
      ...(answer.expires_in === undefined
        ? {}
        : { accessEndsAt: now + answer.expires_in * 1000, lifeMs: answer.expires_in * 1000 }),
      ...(answer.refresh_token_expires_in === undefined
        ? {}
        : { refreshEndsAt: now + answer.refresh_token_expires_in * 1000 }),
    };
    try {
      // ONE write of both halves, before anybody is given the new key. GitHub ended the old pair when it answered: a write that fails
      // leaves nothing good, so it is the end of the sign-in (the person signs in again), never a silent return to the old key.
      const written = await this.deps.book.swap(id, before.refresh, next);
      if (written === 'superseded') {
        const current = await this.deps.book.credential(id);
        return current === undefined ? { kind: 'refused' } : { kind: 'renewed', access: current.access };
      }
    } catch {
      this.#dead.set(id, before.refresh);
      return { kind: 'refused' };
    }
    this.#renewed(id);
    return { kind: 'renewed', access: next.access };
  }
}

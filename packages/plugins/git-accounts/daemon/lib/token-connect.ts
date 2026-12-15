/**
 * Connecting an account with a classic personal access token (P14), daemon side.
 *
 * The person typed the token into a password field on their own device; it arrives ONCE, in one request body, and goes
 * to exactly two places: the provider's "who am I" call (to check it), and the sealed token store the device flow also
 * writes (`AccountBook.upsert`). It is never returned, logged, audited or kept in a variable that outlives the call. A
 * refusal says what to fix in plain words and never echoes any of the typed value.
 */
import { ApiError } from '@ferretry/kernel/contract';
import {
  GIT_ACCOUNT_CODES,
  type GitAccountId,
  type GitProvider,
  type GitTokenConnected,
  gitAccountIdOf,
  missingScopesWords,
} from '../../contract/index.ts';
import { forgeFor } from '../forges/index.ts';
import type { AccountBook } from './accounts.ts';
import type { GithubHttp } from './github-http.ts';

export interface TokenConnectDeps {
  readonly http: GithubHttp;
  readonly book: AccountBook;
  /** Said once a token is stored: the account's earlier "GitHub refused it" note no longer holds. */
  readonly accepted: (id: GitAccountId) => void;
}

export class TokenConnect {
  constructor(private readonly deps: TokenConnectDeps) {}

  async connect(
    provider: GitProvider,
    typed: string,
    replace: boolean,
    expectedLogin?: string,
  ): Promise<GitTokenConnected> {
    const forge = forgeFor(provider);
    const rules = forge.personalToken;
    if (rules === undefined)
      throw new ApiError(
        404,
        `${forge.label} has no token sign-in; use the code sign-in`,
        GIT_ACCOUNT_CODES.tokenUnsupported,
      );
    // Shape first: a fine-grained or app token never leaves this machine.
    const wrong = rules.refuseKind(typed);
    if (wrong !== undefined) throw new ApiError(400, wrong, GIT_ACCOUNT_CODES.tokenWrongKind);

    const who = await this.deps.http.request({ method: 'GET', url: forge.userUrl, bearer: typed });
    if (who.status === 401)
      throw new ApiError(
        400,
        `${forge.label} does not accept that token. It may be mistyped, expired or deleted.`,
        GIT_ACCOUNT_CODES.tokenRejected,
      );
    if (who.status !== 200)
      throw new ApiError(
        502,
        `${forge.label} could not check that token. Try again.`,
        GIT_ACCOUNT_CODES.providerRefused,
      );
    const granted = rules.grantedScopes(who.headers.oauthScopes);
    if (granted === undefined)
      throw new ApiError(
        400,
        'That is not a classic token (it carries no scopes). Make a classic one with the link below.',
        GIT_ACCOUNT_CODES.tokenWrongKind,
      );
    const missing = rules.missingScopes(granted);
    if (missing.length > 0) throw new ApiError(400, missingScopesWords(missing), GIT_ACCOUNT_CODES.tokenMissingScopes);
    const user = forge.parseUser(who.body);
    if (user === undefined)
      throw new ApiError(
        502,
        `${forge.label} did not say who that token is for; nothing was saved`,
        GIT_ACCOUNT_CODES.providerRefused,
      );

    if (expectedLogin !== undefined && expectedLogin.toLowerCase() !== user.login.toLowerCase())
      throw new ApiError(
        409,
        `That token is for @${user.login}; this step needs @${expectedLogin}. Make the token while signed in to GitHub as @${expectedLogin}.`,
        GIT_ACCOUNT_CODES.wrongLogin,
      );
    const id = gitAccountIdOf(provider, user.hostUserId);
    const before = await this.deps.book.find(id);
    await this.deps.book.upsert(
      {
        id,
        provider,
        host: forge.host,
        hostUserId: user.hostUserId,
        login: user.login,
        ...(user.name === undefined ? {} : { name: user.name }),
        ...(user.avatarUrl === undefined ? {} : { avatarUrl: user.avatarUrl }),
        scopes: [...granted],
        connectedBy: 'token',
      },
      typed,
      replace ? {} : { keepExisting: true },
    );
    this.deps.accepted(id);
    return { accountId: id, login: user.login, scopes: [...granted], replaced: before !== undefined };
  }
}

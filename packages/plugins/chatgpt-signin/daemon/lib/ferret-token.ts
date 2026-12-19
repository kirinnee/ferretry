/**
 * Handing a RUNNING ferret the current access token of the ChatGPT login its own runtime spends
 * (`POST /v1/ferrets/:ferretId/chatgpt/token`, docs/chatgpt-sign-in.md › the second documented exception).
 *
 * WHY. `OPENAI_API_KEY` was resolved ONCE, at launch, to an access token that lives an hour; a ferret can live much longer.
 * THE BOUNDARY (docs/secrets.md › The one exception). It extends the ferret's own token in time and no further: the ferret
 * already holds this very token in its environment (the documented GAP). It names no secret (only the variable), answers
 * only for a ferretry-free or ferretry-strict ferret, and only for the login its OWN runtime spends now, while that login is of kind chatgpt and the launch would bind OPENAI_API_KEY to it, and the Vault gives the value
 * back only for a secret THIS plugin minted. It writes nothing and an error never carries provider text or the token.
 */
import { CHATGPT_TOKEN_CODES, RENEW_BUDGET, type RenewAnswer } from '../../contract/index.ts';

export class RenewRefusal extends Error {
  constructor(
    readonly status: 404 | 409 | 429,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RenewRefusal';
  }
}

export interface FerretTokenDeps {
  /** The ferret: its harness and the runtime it was launched on. */
  ferretOf(ferret: string): Promise<{ readonly harness: string; readonly runtime?: string } | undefined>;
  /** The login that runtime spends NOW. */
  loginOf(runtime: string): Promise<string | undefined>;
  /** Whether that login is of Logins kind `chatgpt` (a registration here, and no other kind of login by that name). */
  isChatgptLogin(login: string): Promise<boolean>;
  /** What this launch would bind now: whether `logins:chatgpt` `env(login, harness)` holds `OPENAI_API_KEY`. */
  binds(login: string, harness: string): Promise<boolean>;
  renewed(
    login: string,
  ): Promise<
    | { readonly ok: true; readonly token: string; readonly expiresAt: string }
    | { readonly ok: false; readonly sentence: string }
  >;
  now(): number;
}

export class FerretChatgptTokens {
  private readonly recent = new Map<string, number[]>();

  constructor(private readonly deps: FerretTokenDeps) {}

  private spend(ferret: string): void {
    const now = this.deps.now();
    const live = (this.recent.get(ferret) ?? []).filter(at => now - at < RENEW_BUDGET.windowMs);
    if (live.length >= RENEW_BUDGET.requests) {
      this.recent.set(ferret, live);
      throw new RenewRefusal(
        429,
        CHATGPT_TOKEN_CODES.tooManyRequests,
        'This ferret has asked for its ChatGPT sign-in token too often; wait a minute and ask again.',
      );
    }
    this.recent.set(ferret, [...live, now]);
  }

  /** The ChatGPT login this ferret's launch would bind `OPENAI_API_KEY` to now, or undefined (MCP's shape: what the launch holds). */
  private async boundLogin(ferret: string): Promise<string | undefined> {
    const record = await this.deps.ferretOf(ferret);
    if (record === undefined || record.runtime === undefined) return undefined;
    if (record.harness !== 'ferretry-free' && record.harness !== 'ferretry-strict') return undefined;
    const login = await this.deps.loginOf(record.runtime);
    if (login === undefined || !(await this.deps.isChatgptLogin(login))) return undefined;
    return (await this.deps.binds(login, record.harness)) ? login : undefined;
  }

  async token(ferret: string): Promise<RenewAnswer> {
    this.spend(ferret);
    const login = await this.boundLogin(ferret);
    if (login === undefined)
      throw new RenewRefusal(
        404,
        CHATGPT_TOKEN_CODES.notThisFerretsLogin,
        'This ferret was not launched on a ChatGPT sign-in, so there is no token to give it.',
      );
    const outcome = await this.deps.renewed(login);
    if (!outcome.ok) throw new RenewRefusal(409, CHATGPT_TOKEN_CODES.needsSignIn, outcome.sentence);
    return { variable: 'OPENAI_API_KEY', token: outcome.token, expiresAt: outcome.expiresAt };
  }
}

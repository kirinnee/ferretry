/**
 * Handing a RUNNING ferret the current access token of the ChatGPT login its own runtime spends
 * (`POST /v1/ferrets/:ferretId/chatgpt/token`, docs/chatgpt-sign-in.md › the second documented exception).
 *
 * WHY. `OPENAI_API_KEY` was resolved ONCE, at launch, to an access token that lives an hour; a ferret can live much longer.
 * THE BOUNDARY (docs/secrets.md › The one exception). It extends the ferret's own token in time and no further: the ferret
 * already holds this very token in its environment (the documented GAP). It names no secret (only the variable), answers
 * only for the login the ferret's OWN runtime spends and only while that login is a ChatGPT one, and the Vault gives the value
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
  /** The runtime the ferret was launched on. */
  runtimeOf(ferret: string): Promise<string | undefined>;
  /** The login that runtime spends, and whether that login is a ChatGPT one held here. */
  chatgptLoginOf(runtime: string): Promise<string | undefined>;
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

  async token(ferret: string): Promise<RenewAnswer> {
    this.spend(ferret);
    const runtime = await this.deps.runtimeOf(ferret);
    const login = runtime === undefined ? undefined : await this.deps.chatgptLoginOf(runtime);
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

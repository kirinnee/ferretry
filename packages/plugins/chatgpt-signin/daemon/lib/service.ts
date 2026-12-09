import {
  accessSecretName,
  AUTH_HOST,
  type AccountsFile,
  CHATGPT_SIGNIN,
  DISCOVERY_URL,
  FLOW_TTL_MS,
  idSealName,
  JWKS_URL,
  type LoginRecord,
  type LoginStatusAnswer,
  MAX_FLOWS,
  refreshSealName,
  REFRESH_MARGIN_MS,
  RESOURCE,
  type SignInState,
  TERMINAL_REFRESH_ERRORS,
  TOKEN_URL,
  USAGE_URL,
  isUsageLimit,
  usageErrorSentence,
} from '../../contract/index.ts';
import { buildAuthorizeUrl, redirectPort, redirectUri } from './authorize-url.ts';
import { readCallback } from './callback.ts';
import { type Jwk, verifyIdToken } from './id-token.ts';
import { freshValue, makePkce } from './pkce.ts';
import type {
  AccessSecrets,
  AccountStore,
  AuditBy,
  AuditSink,
  Clock,
  Crypto,
  Http,
  Say,
  SealedTokens,
} from './ports.ts';
import { Unreachable } from './ports.ts';
import { errorCode, parseTokenResponse } from './tokens.ts';

/** Audit kinds (names only; docs/audit.md). */
const AUDIT = {
  signIn: 'fleet.configured:chatgpt-sign-in',
  refresh: 'fleet.configured:chatgpt-refresh',
  signOut: 'fleet.configured:chatgpt-sign-out',
} as const;

const LIMIT_STALE_MS = 5 * 3_600_000;
const REVOKE_ATTEMPTS = 3;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;

export interface ServiceDeps {
  readonly http: Http;
  readonly crypto: Crypto;
  readonly clock: Clock;
  readonly accounts: AccountStore;
  readonly sealed: SealedTokens;
  readonly access: AccessSecrets;
  readonly audit: AuditSink;
  readonly say: Say;
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * Asked again just before a finished sign-in is written: may this name still hold a ChatGPT sign-in (no OTHER kind of
   * login took it while the person was at OpenAI)? Absent, every name may.
   */
  readonly claimable?: (login: string) => Promise<boolean>;
}

interface Flow {
  readonly id: string;
  readonly login: string;
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly redirectUri: string;
  /** Set for a returning registration. */
  readonly clientId?: string;
  readonly expiresAtMs: number;
  phase: SignInState['state'];
  sentence: string;
  planUsage?: boolean;
}

export type RefreshOutcome =
  | { readonly ok: true; readonly expiresAt: string }
  | { readonly ok: false; readonly signedOut: boolean; readonly retryable: boolean; readonly sentence: string };

export type RenewalOutcome =
  | { readonly ok: true; readonly token: string; readonly expiresAt: string }
  | { readonly ok: false; readonly sentence: string };

const form = (
  fields: Readonly<Record<string, string>>,
): { readonly headers: Record<string, string>; readonly body: string } => ({
  headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
  body: new URLSearchParams(fields).toString(),
});

/**
 * The ChatGPT sign-in: flows, refresh, sign-out and the renewal read. It holds NO token in a field: a token goes from the
 * network into the sealed document (refresh, ID) or the Vault (access), and comes back out only to be sent to the issuer
 * or, for the renewal, to the ferret that is spending it.
 */
export class ChatgptSignIn {
  private readonly flows = new Map<string, Flow>();
  private readonly refreshing = new Map<string, Promise<RefreshOutcome>>();
  /** A rotated refresh token the sealed document did not take yet: used by the NEXT refresh so the rotation is never lost. */
  private readonly unsaved = new Map<string, { readonly refresh: string; readonly id?: string }>();
  private readonly retry = new Map<string, { readonly at: number; readonly failures: number }>();

  constructor(private readonly deps: ServiceDeps) {}

  private now(): number {
    return this.deps.clock.nowMs();
  }

  private iso(ms: number): string {
    return new Date(ms).toISOString();
  }

  // ── status ───────────────────────────────────────────────────────────────────────────────────────────────────────

  async holds(login: string): Promise<boolean> {
    return (await this.deps.accounts.read()).logins[login] !== undefined;
  }

  async status(login: string): Promise<LoginStatusAnswer> {
    const record = (await this.deps.accounts.read()).logins[login];
    const base = { login, manageUsageUrl: USAGE_URL } as const;
    if (record === undefined)
      return { ...base, state: 'not-registered', sentence: 'This login has not been signed in with ChatGPT yet.' };
    const limitReached =
      record.limitReachedAt !== undefined && this.now() - Date.parse(record.limitReachedAt) < LIMIT_STALE_MS;
    const common = {
      ...base,
      ...(record.email === undefined ? {} : { email: record.email }),
      planUsage: record.planUsage,
      ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      ...(record.firstSignIn === true ? { firstSignIn: true } : {}),
      ...(limitReached ? { limitReached: true } : {}),
    };
    if (record.status === 'signed-out')
      return { ...common, state: 'signed-out', sentence: record.sentence ?? 'Signed out. Sign in with ChatGPT again.' };
    if (!record.planUsage)
      return {
        ...common,
        state: 'signed-in',
        sentence:
          'Signed in, but ChatGPT plan usage is not enabled, so nothing can be spent. Use Continue with ChatGPT again and approve plan usage, or use an API key login.',
      };
    return {
      ...common,
      state: 'signed-in',
      sentence: limitReached
        ? `Using your ChatGPT plan, which has reached a usage limit. Review it at ${USAGE_URL}.`
        : 'Using your ChatGPT plan.',
    };
  }

  /** Whether this login can be spent now: signed in with plan usage on. */
  async usable(login: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly sentence: string }> {
    const answer = await this.status(login);
    return answer.state === 'signed-in' && answer.planUsage === true
      ? { ok: true }
      : { ok: false, sentence: answer.sentence };
  }

  // ── sign-in ──────────────────────────────────────────────────────────────────────────────────────────────────────

  private prune(): void {
    const now = this.now();
    for (const flow of this.flows.values())
      if (flow.expiresAtMs <= now && flow.phase === 'awaiting-address') {
        flow.phase = 'expired';
        flow.sentence = 'This sign-in took too long and was dropped. Start again.';
      }
    for (const [id, flow] of this.flows) if (flow.expiresAtMs + FLOW_TTL_MS <= now) this.flows.delete(id);
  }

  /** Makes this machine's host id once, before the first sign-in; persisted before it is ever sent. */
  private async hostId(): Promise<string> {
    const current = await this.deps.accounts.read();
    if (current.hostId !== undefined) return current.hostId;
    const made = `urn:uuid:${this.deps.crypto.uuid()}`;
    const saved = await this.deps.accounts.update(file =>
      file.hostId === undefined ? { ...file, hostId: made } : file,
    );
    return saved.hostId ?? made;
  }

  async start(login: string): Promise<{
    readonly flowId: string;
    readonly url: string;
    readonly host: string;
    readonly expiresAt: string;
    readonly sentence: string;
  }> {
    this.prune();
    // One attempt per login: a new one replaces the old.
    for (const [id, flow] of this.flows) if (flow.login === login) this.flows.delete(id);
    if (this.flows.size >= MAX_FLOWS) throw new RangeError('too many sign-ins are waiting; finish or cancel one');
    const hostId = await this.hostId();
    const record = (await this.deps.accounts.read()).logins[login];
    const pkce = await makePkce(this.deps.crypto);
    const state = freshValue(this.deps.crypto);
    const nonce = freshValue(this.deps.crypto);
    const port = redirectPort(new DataView(this.deps.crypto.randomBytes(2).buffer).getUint16(0));
    const redirect = redirectUri(port);
    // A returning registration reuses its issued client id and the retained ID token (a hint to the issuer ONLY).
    const hint = record === undefined ? undefined : await this.deps.sealed.get(idSealName(login));
    const url = buildAuthorizeUrl({
      ...(record === undefined ? {} : { clientId: record.clientId }),
      hostId,
      redirectUri: redirect,
      state,
      nonce,
      challenge: pkce.challenge,
      ...(hint === undefined ? {} : { idTokenHint: hint }),
      ...(record?.email === undefined ? {} : { loginHint: record.email }),
    });
    const id = freshValue(this.deps.crypto).slice(0, 22);
    const expiresAtMs = this.now() + FLOW_TTL_MS;
    this.flows.set(id, {
      id,
      login,
      state,
      nonce,
      verifier: pkce.verifier,
      redirectUri: redirect,
      ...(record === undefined ? {} : { clientId: record.clientId }),
      expiresAtMs,
      phase: 'awaiting-address',
      sentence: 'Waiting for the address of the page that failed to load after you approved.',
    });
    return {
      flowId: id,
      url,
      host: AUTH_HOST,
      expiresAt: this.iso(expiresAtMs),
      sentence:
        'Open the link, sign in with ChatGPT and approve. The page you land on will fail to load: that is expected. Copy its address and paste it here.',
    };
  }

  flow(flowId: string): SignInState | undefined {
    this.prune();
    const flow = this.flows.get(flowId);
    if (flow === undefined) return undefined;
    return {
      flowId: flow.id,
      login: flow.login,
      state: flow.phase,
      sentence: flow.sentence,
      ...(flow.planUsage === undefined ? {} : { planUsage: flow.planUsage }),
    };
  }

  cancel(flowId: string): boolean {
    const flow = this.flows.get(flowId);
    if (flow === undefined) return false;
    if (flow.phase === 'awaiting-address') {
      flow.phase = 'cancelled';
      flow.sentence = 'This sign-in was cancelled. Nothing was saved.';
    }
    return true;
  }

  private fail(flow: Flow, sentence: string): SignInState {
    flow.phase = 'failed';
    flow.sentence = sentence;
    return this.flow(flow.id) as SignInState;
  }

  /** The person pasted the address their browser failed to load. */
  async paste(flowId: string, address: string, by?: AuditBy): Promise<SignInState | undefined> {
    this.prune();
    const flow = this.flows.get(flowId);
    if (flow === undefined) return undefined;
    if (flow.phase !== 'awaiting-address') return this.flow(flowId);
    const outcome = readCallback(address, {
      state: flow.state,
      redirectUri: flow.redirectUri,
      ...(flow.clientId === undefined ? {} : { clientId: flow.clientId }),
    });
    if (!outcome.ok) {
      // A wrong paste consumes nothing; only a declined or inconsistent callback ends the attempt.
      if (outcome.final) return this.fail(flow, outcome.sentence);
      flow.sentence = outcome.sentence;
      return this.flow(flowId);
    }
    flow.phase = 'exchanging';
    flow.sentence = 'Finishing the sign-in…';
    try {
      return await this.exchange(flow, outcome.code, outcome.clientId, by);
    } catch (error) {
      this.deps.say.warn('chatgpt sign-in exchange failed', {
        reason: error instanceof Unreachable ? error.reason : 'internal',
      });
      await this.audit(AUDIT.signIn, 'failed', flow.login, { reason: 'exception' }, by);
      return this.fail(
        flow,
        'The sign-in could not be finished (OpenAI could not be reached, or something went wrong here). Nothing was saved; start again.',
      );
    }
  }

  private async exchange(flow: Flow, code: string, clientId: string, by?: AuditBy): Promise<SignInState> {
    const sent = form({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: flow.verifier,
      redirect_uri: flow.redirectUri,
      resource: RESOURCE,
    });
    const response = await this.deps.http.request({ method: 'POST', url: TOKEN_URL, ...sent });
    if (response.status !== 200) {
      const why = errorCode(response.text);
      await this.audit(
        AUDIT.signIn,
        'failed',
        flow.login,
        {
          status: response.status,
          ...(why === undefined ? {} : { code: why }),
        },
        by,
      );
      return this.fail(
        flow,
        why === 'invalid_grant'
          ? 'OpenAI no longer accepts that sign-in code (codes are used once and expire quickly). Start again.'
          : `OpenAI refused the sign-in (HTTP ${response.status}${why === undefined ? '' : `, ${why}`}). Nothing was saved.`,
      );
    }
    const parsed = parseTokenResponse(response.text);
    if (!parsed.ok) return this.fail(flow, `${parsed.sentence} Nothing was saved.`);
    const tokens = parsed.tokens;
    if (tokens.idToken === undefined)
      return this.fail(flow, 'OpenAI’s answer had no identity token, so nothing was saved.');
    const keys = await this.jwks();
    if (keys === undefined)
      return this.fail(
        flow,
        'OpenAI’s signing keys could not be fetched, so the sign-in could not be checked. Nothing was saved; start again.',
      );
    const verified = await verifyIdToken(tokens.idToken, { keys, clientId, nonce: flow.nonce, nowMs: this.now() });
    if (!verified.ok) {
      await this.audit(AUDIT.signIn, 'failed', flow.login, { reason: 'id-token' }, by);
      return this.fail(flow, verified.sentence);
    }
    const prior = (await this.deps.accounts.read()).logins[flow.login];
    // A returning account must be the same account; never replace a registration with another identity's tokens.
    if (prior !== undefined && prior.subject !== verified.claims.sub) {
      await this.audit(AUDIT.signIn, 'refused', flow.login, { reason: 'different-account' }, by);
      return this.fail(
        flow,
        'You signed in as a different ChatGPT account than this login’s. Nothing was changed; add the other account as its own login.',
      );
    }
    if (this.deps.claimable !== undefined && !(await this.deps.claimable(flow.login))) {
      await this.audit(AUDIT.signIn, 'refused', flow.login, { reason: 'name-taken' }, by);
      return this.fail(
        flow,
        'That name now belongs to another kind of login, so nothing was saved. Use a new name for the ChatGPT login and start again.',
      );
    }
    // Order: sealed tokens first (the refresh token is the one that cannot be re-issued), then the access token, then the facts.
    await this.deps.sealed.put(refreshSealName(flow.login), tokens.refreshToken);
    await this.deps.sealed.put(idSealName(flow.login), tokens.idToken);
    if (tokens.planUsage) await this.deps.access.put(accessSecretName(flow.login), tokens.accessToken);
    else await this.deps.access.remove(accessSecretName(flow.login));
    const expiresAtMs = this.now() + tokens.expiresInSeconds * 1000;
    const record: LoginRecord = {
      clientId,
      subject: verified.claims.sub,
      ...(verified.claims.email === undefined ? {} : { email: verified.claims.email }),
      scopes: [...tokens.scopes],
      planUsage: tokens.planUsage,
      signedInAt: this.iso(this.now()),
      ...(tokens.planUsage ? { expiresAt: this.iso(expiresAtMs) } : {}),
      status: 'signed-in',
      ...(tokens.planUsage && prior?.planUsage !== true ? { firstSignIn: true } : {}),
    };
    await this.deps.accounts.update(file => ({ ...file, logins: { ...file.logins, [flow.login]: record } }));
    this.unsaved.delete(flow.login);
    this.retry.delete(flow.login);
    flow.phase = 'done';
    flow.planUsage = tokens.planUsage;
    flow.sentence = tokens.planUsage
      ? 'Signed in with ChatGPT. Your ChatGPT plan will be used.'
      : 'Signed in, but ChatGPT plan usage was not approved, so nothing can be spent. Sign in again and approve plan usage, or use an API key login.';
    await this.audit(
      AUDIT.signIn,
      'succeeded',
      flow.login,
      {
        planUsage: tokens.planUsage,
        returning: prior !== undefined,
      },
      by,
    );
    return this.flow(flow.id) as SignInState;
  }

  private async jwks(): Promise<readonly Jwk[] | undefined> {
    try {
      const response = await this.deps.http.request({
        method: 'GET',
        url: JWKS_URL,
        headers: { accept: 'application/json' },
      });
      if (response.status !== 200) return undefined;
      const body: unknown = JSON.parse(response.text);
      const keys = typeof body === 'object' && body !== null ? (body as { keys?: unknown }).keys : undefined;
      return Array.isArray(keys) ? (keys as Jwk[]) : undefined;
    } catch {
      return undefined;
    }
  }

  // ── refresh ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Refreshes one login's tokens. ONE refresh per login at a time: a caller that arrives while one runs gets its result. */
  refresh(login: string): Promise<RefreshOutcome> {
    const running = this.refreshing.get(login);
    if (running !== undefined) return running;
    const started = this.refreshOnce(login).finally(() => {
      this.refreshing.delete(login);
    });
    this.refreshing.set(login, started);
    return started;
  }

  private async refreshOnce(login: string): Promise<RefreshOutcome> {
    const record = (await this.deps.accounts.read()).logins[login];
    if (record === undefined || record.status !== 'signed-in')
      return {
        ok: false,
        signedOut: true,
        retryable: false,
        sentence: record?.sentence ?? 'This login is not signed in with ChatGPT.',
      };
    const pending = this.unsaved.get(login);
    const refreshToken = pending?.refresh ?? (await this.deps.sealed.get(refreshSealName(login)));
    if (refreshToken === undefined)
      return await this.signedOutBy(
        login,
        'The ChatGPT sign-in has no renewable session left. Sign in with ChatGPT again.',
      );
    let response: { readonly status: number; readonly text: string };
    try {
      response = await this.deps.http.request({
        method: 'POST',
        url: TOKEN_URL,
        ...form({
          grant_type: 'refresh_token',
          client_id: record.clientId,
          refresh_token: refreshToken,
          resource: RESOURCE,
        }),
      });
    } catch (error) {
      this.deps.say.warn('chatgpt refresh could not reach OpenAI', {
        login,
        reason: error instanceof Unreachable ? error.reason : 'internal',
      });
      return this.later(
        login,
        'OpenAI could not be reached to renew the ChatGPT sign-in; Ferretry keeps it and will try again.',
      );
    }
    if (response.status !== 200) {
      const why = errorCode(response.text);
      if (why !== undefined && TERMINAL_REFRESH_ERRORS.includes(why)) {
        await this.audit(AUDIT.refresh, 'failed', login, { status: response.status, code: why });
        return await this.signedOutBy(
          login,
          'The ChatGPT sign-in is no longer valid (it was disconnected, expired or revoked). Sign in with ChatGPT again.',
        );
      }
      if (why === 'invalid_client') {
        await this.audit(AUDIT.refresh, 'failed', login, { status: response.status, code: why });
        return {
          ok: false,
          signedOut: false,
          retryable: false,
          sentence:
            'OpenAI no longer accepts Ferretry’s registration for this login. Sign in with ChatGPT again to register it afresh.',
        };
      }
      // A temporary failure (network, 5xx, 429, anything else): keep every token, back off.
      await this.audit(AUDIT.refresh, 'failed', login, {
        status: response.status,
        ...(why === undefined ? {} : { code: why }),
      });
      return this.later(
        login,
        `OpenAI could not renew the ChatGPT sign-in just now (HTTP ${response.status}); Ferretry keeps it and will try again.`,
      );
    }
    const parsed = parseTokenResponse(response.text, record.scopes);
    if (!parsed.ok) return this.later(login, `${parsed.sentence} Ferretry keeps the sign-in and will try again.`);
    const tokens = parsed.tokens;
    // The rotation: the replacement refresh token is held in memory first, then sealed BEFORE anything else changes. If
    // sealing fails it is still the one the next refresh uses, so a rotation the issuer already made is never lost.
    this.unsaved.set(login, {
      refresh: tokens.refreshToken,
      ...(tokens.idToken === undefined ? {} : { id: tokens.idToken }),
    });
    try {
      await this.deps.sealed.put(refreshSealName(login), tokens.refreshToken);
      if (tokens.idToken !== undefined) await this.deps.sealed.put(idSealName(login), tokens.idToken);
      this.unsaved.delete(login);
      if (tokens.planUsage) await this.deps.access.put(accessSecretName(login), tokens.accessToken);
      else await this.deps.access.remove(accessSecretName(login));
    } catch (error) {
      this.deps.say.warn('chatgpt refresh could not store the renewed tokens', {
        login,
        reason: error instanceof Error ? error.name : 'internal',
      });
      return this.later(login, 'The renewed ChatGPT sign-in could not be stored just now; Ferretry will try again.');
    }
    const expiresAt = this.iso(this.now() + tokens.expiresInSeconds * 1000);
    await this.deps.accounts.update(file => {
      const current = file.logins[login];
      if (current === undefined) return file;
      const next: LoginRecord = {
        ...current,
        scopes: [...tokens.scopes],
        planUsage: tokens.planUsage,
        status: 'signed-in',
        ...(tokens.planUsage ? { expiresAt } : {}),
      };
      const { sentence: _drop, ...rest } = next;
      return { ...file, logins: { ...file.logins, [login]: rest } };
    });
    this.retry.delete(login);
    await this.audit(AUDIT.refresh, 'succeeded', login, { planUsage: tokens.planUsage });
    return { ok: true, expiresAt };
  }

  private later(login: string, sentence: string): RefreshOutcome {
    const failures = (this.retry.get(login)?.failures ?? 0) + 1;
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1));
    this.retry.set(login, { at: this.now() + wait, failures });
    return { ok: false, signedOut: false, retryable: true, sentence };
  }

  private async signedOutBy(login: string, sentence: string): Promise<RefreshOutcome> {
    await this.clearTokens(login);
    await this.deps.accounts.update(file => {
      const current = file.logins[login];
      if (current === undefined) return file;
      const { expiresAt: _expires, ...rest } = current;
      return { ...file, logins: { ...file.logins, [login]: { ...rest, status: 'signed-out', sentence } } };
    });
    this.unsaved.delete(login);
    this.retry.delete(login);
    return { ok: false, signedOut: true, retryable: false, sentence };
  }

  private async clearTokens(login: string): Promise<void> {
    await this.deps.sealed.remove(refreshSealName(login));
    await this.deps.sealed.remove(idSealName(login));
    await this.deps.access.remove(accessSecretName(login));
  }

  /** The timer's work: renew every signed-in login whose access token is inside the margin (and whose back-off has passed). */
  async tick(): Promise<void> {
    const file: AccountsFile = await this.deps.accounts.read();
    for (const [login, record] of Object.entries(file.logins)) {
      if (record.status !== 'signed-in' || !record.planUsage) continue;
      const due = record.expiresAt === undefined || Date.parse(record.expiresAt) - this.now() <= REFRESH_MARGIN_MS;
      if (!due) continue;
      const wait = this.retry.get(login);
      if (wait !== undefined && wait.at > this.now()) continue;
      await this.refresh(login);
    }
  }

  // ── the one sanctioned read of an access token (docs/secrets.md › the second exception) ─────────────────────────

  /** A renewed access token for a running ferret's login: refreshed first when it is inside the margin. */
  async renewed(login: string): Promise<RenewalOutcome> {
    const record = (await this.deps.accounts.read()).logins[login];
    if (record === undefined || record.status !== 'signed-in' || !record.planUsage)
      return { ok: false, sentence: (await this.status(login)).sentence };
    if (record.expiresAt === undefined || Date.parse(record.expiresAt) - this.now() <= REFRESH_MARGIN_MS) {
      const outcome = await this.refresh(login);
      if (!outcome.ok && outcome.signedOut) return { ok: false, sentence: outcome.sentence };
    }
    const fresh = (await this.deps.accounts.read()).logins[login];
    const token = await this.deps.access.read?.(accessSecretName(login));
    if (fresh?.expiresAt === undefined || token === undefined || token.trim() === '')
      return {
        ok: false,
        sentence:
          'The ChatGPT sign-in could not be renewed just now. Try again in a moment, or sign in with ChatGPT again.',
      };
    return { ok: true, token: token.trim(), expiresAt: fresh.expiresAt };
  }

  // ── usage errors ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** A Responses error the agent met: the one sentence, and the quota view remembers a usage limit. */
  async noteUsageError(login: string, code: string | undefined): Promise<string> {
    if (isUsageLimit(code))
      await this.deps.accounts.update(file => {
        const current = file.logins[login];
        return current === undefined
          ? file
          : { ...file, logins: { ...file.logins, [login]: { ...current, limitReachedAt: this.iso(this.now()) } } };
      });
    return usageErrorSentence(code);
  }

  async welcomeSeen(login: string): Promise<void> {
    await this.deps.accounts.update(file => {
      const current = file.logins[login];
      if (current === undefined || current.firstSignIn !== true) return file;
      const { firstSignIn: _seen, ...rest } = current;
      return { ...file, logins: { ...file.logins, [login]: rest } };
    });
  }

  // ── sign-out ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Revokes the renewable session (retrying a network failure or 5xx), then clears every token locally. */
  async signOut(
    login: string,
    by?: AuditBy,
  ): Promise<{ readonly revoked: boolean; readonly sentence: string } | undefined> {
    const record = (await this.deps.accounts.read()).logins[login];
    if (record === undefined) return undefined;
    const refreshToken = this.unsaved.get(login)?.refresh ?? (await this.deps.sealed.get(refreshSealName(login)));
    let revoked = refreshToken === undefined;
    if (refreshToken !== undefined) {
      const endpoint = await this.revocationEndpoint();
      for (let attempt = 0; attempt < REVOKE_ATTEMPTS && !revoked && endpoint !== undefined; attempt += 1) {
        try {
          const response = await this.deps.http.request({
            method: 'POST',
            url: endpoint,
            ...form({ token: refreshToken, token_type_hint: 'refresh_token', client_id: record.clientId }),
          });
          if (response.status === 200) revoked = true;
          else if (response.status < 500) break;
        } catch {
          // A network failure: retry with backoff while the token is still held.
        }
        if (!revoked && attempt + 1 < REVOKE_ATTEMPTS)
          await (this.deps.sleep ?? (async () => undefined))(1_000 * (attempt + 1));
      }
    }
    const sentence = revoked
      ? 'Signed out. OpenAI confirmed the sign-in was ended.'
      : `Signed out here, but OpenAI did not confirm the sign-in was ended. To be sure, disconnect Ferretry in ChatGPT settings (${USAGE_URL}).`;
    await this.signedOutBy(login, sentence);
    await this.audit(AUDIT.signOut, 'succeeded', login, { revoked }, by);
    return { revoked, sentence };
  }

  /** The revocation endpoint from the issuer's discovery document, accepted only on the issuer's own host over https. */
  private async revocationEndpoint(): Promise<string | undefined> {
    try {
      const response = await this.deps.http.request({
        method: 'GET',
        url: DISCOVERY_URL,
        headers: { accept: 'application/json' },
      });
      if (response.status !== 200) return undefined;
      const body: unknown = JSON.parse(response.text);
      const endpoint =
        typeof body === 'object' && body !== null
          ? (body as { revocation_endpoint?: unknown }).revocation_endpoint
          : undefined;
      if (typeof endpoint !== 'string') return undefined;
      const url = new URL(endpoint);
      return url.protocol === 'https:' && url.hostname === AUTH_HOST ? url.toString() : undefined;
    } catch {
      return undefined;
    }
  }

  private async audit(
    event: string,
    outcome: 'succeeded' | 'refused' | 'failed',
    login: string,
    detail: Readonly<Record<string, string | number | boolean>>,
    by?: AuditBy,
  ): Promise<void> {
    try {
      await this.deps.audit.record({
        event,
        outcome,
        subject: login,
        detail: { plugin: CHATGPT_SIGNIN, ...detail },
        ...(by === undefined ? {} : { actor: by }),
      });
    } catch {
      // An audit that cannot be written never blocks a sign-in or a refresh.
    }
  }
}

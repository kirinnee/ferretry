import type { HarnessKey, LoginKind, LoginQuota, LoginStatus } from '@ferretry/core-ferrets/contract';
import { err, ok, type Result } from '@ferretry/std';
import { ACCESS_TOKEN_VARIABLE, accessSecretReference, CHATGPT_LOGIN_KIND, USAGE_URL } from '../contract/index.ts';
import type { ChatgptSignIn } from './lib/service.ts';

/** The harnesses that spend a ChatGPT sign-in: Ferretry's own, never Claude Code or Codex (their sign-ins are theirs). */
const isFerretryHarness = (harness: string): boolean => harness === 'ferretry-free' || harness === 'ferretry-strict';

export interface KindDeps {
  readonly service: ChatgptSignIn;
  /** A synchronous answer for `holds`: the logins this machine holds a ChatGPT registration for (loaded before listen, kept current). */
  readonly held: () => ReadonlySet<string>;
}

/**
 * `logins:chatgpt` (§4.4). The values live only in the Vault and the sealed document: `env` returns the one
 * `${secret:NAME}` REFERENCE, and only for a login that is signed in with plan usage on. There is no `credential` (no file
 * is shared) and nothing here ever returns a token.
 */
export function chatgptKind(deps: KindDeps): LoginKind & Required<Pick<LoginKind, 'launchEnvironment'>> {
  const { service } = deps;
  return {
    key: CHATGPT_LOGIN_KIND,
    fields: [],
    // Filled with the two Ferretry harness keys when the harness PR (G) lands and the keys exist: `accepts` there names this kind.
    harnesses: [],
    holds: login => deps.held().has(login),
    signIn: async login => {
      const started = await service.start(login);
      return { kind: 'browser', url: started.url };
    },
    status: async (login): Promise<LoginStatus> => {
      const status = await service.status(login);
      return status.state === 'signed-in' && status.planUsage === true
        ? { state: 'signed-in', ...(status.expiresAt === undefined ? {} : { refreshDue: status.expiresAt as never }) }
        : { state: status.state === 'signed-in' ? 'expired' : 'signed-out', sentence: status.sentence };
    },
    refresh: async login => {
      const outcome = await service.refresh(login);
      return outcome.ok
        ? { state: 'signed-in', refreshDue: outcome.expiresAt as never }
        : { state: outcome.signedOut ? 'signed-out' : 'expired', sentence: outcome.sentence };
    },
    // OpenAI publishes no usage-read endpoint for this flow: the view states a limit it learned from an error, and the link.
    quota: async (login): Promise<LoginQuota | undefined> => {
      void login;
      void USAGE_URL;
      return undefined;
    },
    env: async (login, harness: HarnessKey): Promise<Readonly<Record<string, string>>> =>
      isFerretryHarness(harness) && (await service.usable(login)).ok
        ? { [ACCESS_TOKEN_VARIABLE]: accessSecretReference(login) }
        : {},
    launchEnvironment: async (login, harness): Promise<Result<Readonly<Record<string, string>>, string>> => {
      if (!isFerretryHarness(harness)) return ok({});
      const usable = await service.usable(login);
      return usable.ok ? ok({}) : err(usable.sentence);
    },
  };
}

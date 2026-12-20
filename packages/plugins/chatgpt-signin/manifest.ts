import { definePlugin, route } from '@ferretry/kernel/manifest';
import { audit, cap } from '@ferretry/core-gate/contract';
import { FerretsPort, Logins } from '@ferretry/core-ferrets/contract';
import { GatePort } from '@ferretry/core-gate/contract';
import { SealedDocumentsPort, VaultPort } from '@ferretry/core-vault/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import {
  ACCESS_SECRET_PATTERN,
  API_HOST,
  AUTH_HOST,
  CHATGPT_ACCOUNTS,
  CHATGPT_LOGIN_KIND,
  CHATGPT_SIGNIN,
  CHATGPT_TOKENS,
} from './contract/index.ts';

/**
 * Sign in with ChatGPT (docs/chatgpt-sign-in.md): Ferretry's OWN OAuth client for OpenAI's documented open-source
 * ChatGPT-plan flow. It fills the `chatgpt` login kind; a person signs in from the PWA (a link, then the pasted address
 * of the page that failed to load), the daemon holds the tokens (refresh in a sealed document, access in the Vault) and
 * renews them before they lapse. Never the Codex CLI's sign-in, client id or `auth.json`.
 */
export default definePlugin({
  id: CHATGPT_SIGNIN,
  title: 'Sign in with ChatGPT',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  simpleModeUi: 'hidden',
  kinds: ['login'],

  needs: { gate: GatePort, vault: VaultPort, sealed: SealedDocumentsPort, ferrets: FerretsPort },
  uses: { logins: LoginsPort, runtimes: RuntimesPort },

  actions: {
    routes: [
      route('POST /v1/chatgpt-signin/sign-in', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: {
          skip: 'the sign-in service records the outcome itself (fleet.configured:chatgpt-sign-in), names only',
        },
        guard: { none: 'a flow state names an authorization link and a state value, which authorize nothing alone' },
        naturallyIdempotent:
          'one attempt per login: a repeat replaces the waiting attempt with a fresh link; nothing is sent to OpenAI and no token is made',
      }),
      route('GET /v1/chatgpt-signin/sign-in/:flowId', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'a read of a flow the person started' },
        guard: { none: 'one sentence and a state word; no token, code or link has a field' },
      }),
      route('POST /v1/chatgpt-signin/sign-in/:flowId', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: {
          skip: 'the sign-in service records the outcome itself (fleet.configured:chatgpt-sign-in), names only',
        },
        guard: {
          none: 'the pasted address carries a one-use code that only the PKCE verifier held here can redeem; it is kept nowhere',
        },
        naturallyIdempotent:
          'the first paste moves the attempt past awaiting-address; a repeat finds it there and answers its state without a second code exchange',
      }),
      route('DELETE /v1/chatgpt-signin/sign-in/:flowId', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit('fleet.configured:chatgpt-sign-in-cancel'),
        guard: { none: 'ends an attempt held in memory; it carries nothing' },
        naturallyIdempotent:
          'a repeat finds the attempt already cancelled and answers the same; once it has expired the answer is 404 and nothing else changes',
      }),
      route('GET /v1/chatgpt-signin/logins/:login', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read' },
        guard: { none: 'status words, an email, a time and a link; no token or digest has a field' },
      }),
      route('POST /v1/chatgpt-signin/logins/:login/sign-out', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: {
          skip: 'the sign-in service records the outcome itself (fleet.configured:chatgpt-sign-out), names only',
        },
        guard: { none: 'an outcome word and one sentence' },
        naturallyIdempotent:
          'the first sign-out revokes and clears every token; a repeat finds none left, asks OpenAI nothing and ends in the same signed-out state',
      }),
      route('POST /v1/chatgpt-signin/logins/:login/welcome-seen', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'clears the first-sign-in notice; nothing else changes' },
        guard: { none: 'carries nothing' },
        naturallyIdempotent: 'clears one first-sign-in flag; a repeat finds it already clear and changes nothing',
      }),
      // THE SECOND DOCUMENTED EXCEPTION (docs/secrets.md › The one exception): a running ferret gets the renewed access token of
      // the ChatGPT login its own runtime spends. The handler refuses every caller but that ferret's own session credential.
      route('POST /v1/ferrets/:ferretId/chatgpt/token', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('secrets', 'use'),
        noStore: true,
        audit: audit('secrets.used'),
        guard: {
          none: 'the second sanctioned exception: the answering ferret’s own ChatGPT access token, to that ferret only',
        },
        naturallyIdempotent:
          'a repeat answers the login’s current token: a renewal runs at most once at a time per login and only inside the expiry margin, so a repeat gets the same renewed token; no receipt is kept because it would store the token',
      }),
    ],
  },

  /** Never reached by a ferret, through any root: the sealed refresh and ID tokens (`PrivacyDecl`). */
  privacy: {
    private: ['tokens.json'],
    public: [
      {
        path: 'accounts.json',
        reason:
          'Sign-in facts that are not secret: the issued client id, the account subject and email, scopes, expiry and this machine’s host id, never a token; the refresh and ID tokens are sealed in tokens.json.',
      },
    ],
  },
  data: {
    state: [CHATGPT_ACCOUNTS, CHATGPT_TOKENS.state],
  },

  hooks: {
    takes: [{ hook: Logins, key: CHATGPT_LOGIN_KIND }],
  },

  permissions: {
    network: [AUTH_HOST, API_HOST],
    spawn: [],
    secrets: [],
    // The access token a sign-in files in the Vault: one name per login, and no others.
    mintedSecrets: [ACCESS_SECRET_PATTERN],
    // Reads back ONLY an access token this plugin itself minted, for the one route above (the Vault's `mintedValueOf` reader).
    revealMinted: true,
  },
});

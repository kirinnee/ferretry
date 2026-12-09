import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { auditKind } from '@ferretry/core-gate/contract';
import { milliseconds } from '@ferretry/std';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { ACCESS_TOKEN_VARIABLE } from '../contract/index.ts';
import { chatgptKind } from './kind.ts';
import { webCrypto } from './adapters/crypto.ts';
import { FetchHttp } from './adapters/http.ts';
import { sealedTokens } from './adapters/sealed.ts';
import { StateAccounts } from './adapters/state.ts';
import { vaultAccess } from './adapters/vault-access.ts';
import { FerretChatgptTokens } from './lib/ferret-token.ts';
import { ChatgptSignIn } from './lib/service.ts';
import { chatgptRoutes } from './routes.ts';

/** How often the refresh timer looks. A login is renewed when its access token is inside the margin (5 minutes). */
const TICK_MS = 60_000;

/**
 * The ChatGPT sign-in daemon half (docs/chatgpt-sign-in.md). It fills `logins:chatgpt`, serves the sign-in routes and the
 * one renewal route, and renews every signed-in login before its access token lapses. Tokens: the refresh and ID tokens in
 * this plugin's own sealed document, the access token as a Vault secret this plugin mints; none is ever logged or answered.
 */
export default implementDaemon(manifest, {
  build(ctx) {
    const { kernel } = ctx;
    const { gate, vault, sealed, ferrets } = ctx.needs;
    const accounts = new StateAccounts(kernel.state);
    const held = new Set<string>();
    // True while no OTHER kind of login (Logins' own files: keys, proxies, harness sign-ins) holds the name.
    const isOtherKindFree = async (login: string): Promise<boolean> =>
      (await ctx.uses.logins.current()?.get(login as never)) === undefined;
    const reload = async (): Promise<void> => {
      const file = await accounts.read();
      const next = new Set<string>();
      for (const login of Object.keys(file.logins)) if (await isOtherKindFree(login)) next.add(login);
      held.clear();
      for (const login of next) held.add(login);
    };
    const service = new ChatgptSignIn({
      http: new FetchHttp(kernel.fetch),
      crypto: webCrypto,
      clock: { nowMs: () => kernel.clock.nowMs() },
      accounts,
      claimable: async login => await isOtherKindFree(login),
      sealed: sealedTokens(sealed, kernel.state),
      access: vaultAccess(vault),
      audit: {
        record: async entry =>
          await gate.audit({
            event: auditKind(entry.event),
            actor: entry.actor ?? { kind: 'host' },
            outcome: entry.outcome,
            subject: entry.subject,
            ...(entry.detail === undefined ? {} : { detail: entry.detail }),
          }),
      },
      say: {
        info: (message, fields) => kernel.log.info(message, fields),
        warn: (message, fields) => kernel.log.warn(message, fields),
      },
      sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    });
    // A login is of kind chatgpt only while no OTHER kind of login holds the name. Every live check also refreshes the one
    // set `holds` answers from, so a launch never reads a name Logins took after the last reload.
    const isChatgptLogin = async (login: string): Promise<boolean> => {
      const live = (await service.holds(login)) && (await isOtherKindFree(login));
      if (live) held.add(login);
      else held.delete(login);
      return live;
    };
    const base = chatgptKind({ service, held: () => held });
    const kind = {
      ...base,
      env: async (login: string, harness: HarnessKey) => {
        await isChatgptLogin(login);
        return await base.env(login, harness);
      },
      launchEnvironment: async (login: string, harness: HarnessKey) => {
        await isChatgptLogin(login);
        return await base.launchEnvironment(login, harness);
      },
    };
    const tokens = new FerretChatgptTokens({
      ferretOf: async ferret => {
        const record = await ferrets.get(ferret as never);
        return record === undefined ? undefined : { harness: record.harness, runtime: record.runtime };
      },
      loginOf: async runtime => (await ctx.uses.runtimes.current()?.get(runtime as never))?.login,
      isChatgptLogin,
      binds: async (login, harness) => (await kind.env(login, harness as never))[ACCESS_TOKEN_VARIABLE] !== undefined,
      renewed: login => service.renewed(login),
      now: () => kernel.clock.nowMs(),
    });
    kernel.jobs.add({
      id: 'chatgpt-signin.refresh',
      schedule: { every: milliseconds(TICK_MS) },
      run: async () => {
        await service.tick();
        await reload();
      },
    });
    return {
      routes: chatgptRoutes({
        service,
        tokens,
        known: isOtherKindFree,
        changed: () => void reload(),
      }),
      hooks: { 'logins:chatgpt': kind },
      beforeListen: async () => await reload(),
    };
  },
});

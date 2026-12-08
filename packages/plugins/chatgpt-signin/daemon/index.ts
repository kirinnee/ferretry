import { auditKind } from '@ferretry/core-gate/contract';
import { milliseconds } from '@ferretry/std';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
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
    const reload = async (): Promise<void> => {
      const file = await accounts.read();
      held.clear();
      for (const login of Object.keys(file.logins)) held.add(login);
    };
    const service = new ChatgptSignIn({
      http: new FetchHttp(kernel.fetch),
      crypto: webCrypto,
      clock: { nowMs: () => kernel.clock.nowMs() },
      accounts,
      sealed: sealedTokens(sealed, kernel.state),
      access: vaultAccess(vault),
      audit: {
        record: async entry =>
          await gate.audit({
            event: auditKind(entry.event),
            actor: { kind: 'host' },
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
    const tokens = new FerretChatgptTokens({
      runtimeOf: async ferret => (await ferrets.get(ferret as never))?.runtime,
      chatgptLoginOf: async runtime => {
        const summary = await ctx.uses.runtimes.current()?.get(runtime as never);
        return summary !== undefined && (await service.holds(summary.login)) ? summary.login : undefined;
      },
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
        known: async login => held.has(login) || (await ctx.uses.logins.current()?.get(login as never)) !== undefined,
        changed: () => void reload(),
      }),
      hooks: { 'logins:chatgpt': chatgptKind({ service, held: () => held }) },
      beforeListen: async () => await reload(),
    };
  },
});

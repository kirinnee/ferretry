import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { KIRO, KIRO_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { kiroHarness, KIRO_NEEDS_REPO_GATE } from './harness.ts';

/** What a start without a Kiro login answers, instead of starting a ferret that prints "Not logged in". */
const KIRO_NO_LOGIN =
  'Kiro needs a Kiro API key: choose a Kiro API-key login for it (Kiro’s own browser sign-in is not used)';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(KIRO_CONFIG) ?? {});
    return {
      hooks: {
        // MCP's inventory words a Kiro ferret by this switch; MCP offers the hook so it never has to use Kiro.
        'mcp.harness-trust': () => [
          { id: 'kiro', item: { trustsWorkspace: harness => harness === KIRO && config().trustWorkspace } },
        ],
        'harnesses:kiro': kiroHarness(
          ctx.kernel,
          config,
          () => ctx.uses.acp.current(),
          () => ctx.uses.runtimes.current(),
          undefined,
          () => ctx.uses.mcp.current() !== undefined,
        ),
        'start.decide': async input => {
          if (input.harness !== 'kiro') return { allow: true };
          const logins = ctx.uses.logins.current();
          if (input.login === undefined || logins === undefined) return { allow: false, reason: KIRO_NO_LOGIN };
          const reason = await logins.launchRefusal(input.login, input.harness);
          if (reason !== undefined) return { allow: false, reason };
          if (ctx.uses.mcp.current() === undefined)
            return {
              allow: false,
              reason: KIRO_NEEDS_REPO_GATE,
            };
          if (input.fast === true)
            return { allow: false, reason: 'Kiro does not offer Ferretry fast mode', code: 'unservable_model' };
          return { allow: true };
        },
      },
    };
  },
});

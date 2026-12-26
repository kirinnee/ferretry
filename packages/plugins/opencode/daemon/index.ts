import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { OPENCODE_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { liveRepliesOn } from '@ferretry/core-ferrets/contract';
import { RuntimeIdSchema } from '@ferretry/plugin-runtimes/contract';
import { opencodeHarness, type OpencodeChannelSource } from './harness.ts';
import { opencodeModels, opencodeProviderEnvironment } from './lib/models.ts';
import { providerCatalog } from './lib/provider-catalog.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(OPENCODE_CONFIG) ?? {});
    // How a NEW ferret's route is chosen: its runtime's `channel` (Runtimes' cached configuration), resolved by `resolveChannel` in `runnerFor`.
    // Live replies is the applied plugin switch (`liveRepliesOn`), the same read Runtimes makes for its Replies view.
    const channel: OpencodeChannelSource = {
      asked: async runtime => {
        const runtimes = ctx.uses.runtimes.current();
        if (runtimes === undefined) throw new Error('The runtime channel is not available');
        return await runtimes.channel(RuntimeIdSchema.parse(runtime));
      },
      liveOn: () => liveRepliesOn(ctx.kernel),
    };
    // ONE read of the catalog's provider variables, shared by the launch strip and the reservation (and warmed before a start builds its environment).
    const providers = providerCatalog(() => opencodeProviderEnvironment(ctx.uses.logins.current()));
    return {
      // How this harness's ferrets' questions are met, told to the ACP runner before it listens: it asks this at each question of an agent
      // it joined again after a restart (a run file never holds it), so a setting changed meanwhile counts and none said means ask.
      beforeListen: async () => {
        ctx.uses.acp
          .current()
          ?.permissionsFor?.('opencode', () => (config().permissionMode === 'skip' ? 'allow-once' : 'ask'));
      },
      hooks: {
        'harnesses:opencode': opencodeHarness(
          ctx.kernel,
          config,
          login => opencodeModels(ctx.uses.logins.current(), login, ctx.kernel.clock.nowMs()),
          undefined,
          () => ctx.uses.acp.current(),
          channel,
          providers,
        ),
        'start.decide': async input => {
          if (input.harness !== 'opencode') return { allow: true };
          await providers.decide(input.ferret); // this launch's ONE snapshot; Ferrets reserves by the shared set (a superset of it) next
          const logins = ctx.uses.logins.current();
          if (input.login === undefined || logins === undefined)
            return { allow: false, reason: 'Choose an API-key or endpoint login for OpenCode' };
          const reason = await logins.launchRefusal(input.login, input.harness);
          if (reason !== undefined) return { allow: false, reason };
          if (input.fast === true)
            return { allow: false, reason: 'OpenCode does not offer Ferretry fast mode', code: 'unservable_model' };
          return { allow: true };
        },
      },
    };
  },
});

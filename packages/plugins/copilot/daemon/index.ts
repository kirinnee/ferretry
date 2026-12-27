import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { COPILOT_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { liveRepliesOn } from '@ferretry/core-ferrets/contract';
import { RuntimeIdSchema } from '@ferretry/plugin-runtimes/contract';
import { copilotHarness, type CopilotChannelSource } from './harness.ts';
import { copilotModels } from './lib/models.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(COPILOT_CONFIG) ?? {});
    // How a NEW ferret's route is chosen: its runtime's `channel` (Runtimes' narrow cached read, never the catalog), resolved in `runnerFor`.
    // Live replies is the applied plugin switch (`liveRepliesOn`), the same read Runtimes makes for its Replies view.
    const channel: CopilotChannelSource = {
      asked: async runtime => await ctx.uses.runtimes.current()?.channel(RuntimeIdSchema.parse(runtime)),
      liveOn: () => liveRepliesOn(ctx.kernel),
    };
    return {
      // How this harness's ferrets' questions are met, told to the ACP runner before it listens: it asks this at each question of an agent
      // it joined again after a restart (a run file never holds it), so a setting changed meanwhile counts and none said means ask.
      beforeListen: async () => {
        ctx.uses.acp
          .current()
          ?.permissionsFor?.('copilot', () => (config().permissionMode === 'skip' ? 'allow-once' : 'ask'));
      },
      hooks: {
        'harnesses:copilot': copilotHarness(
          ctx.kernel,
          config,
          login => copilotModels(ctx.uses.logins.current(), login),
          undefined,
          undefined,
          () => ctx.uses.acp.current(),
          channel,
        ),
        'start.decide': async input => {
          if (input.harness !== 'copilot') return { allow: true };
          const logins = ctx.uses.logins.current();
          if (input.login === undefined || logins === undefined)
            return {
              allow: false,
              reason: 'Choose a GitHub Copilot login (a GitHub token or your own provider key) for Copilot',
            };
          const reason = await logins.launchRefusal(input.login, input.harness);
          if (reason !== undefined) return { allow: false, reason };
          if (input.fast === true)
            return {
              allow: false,
              reason: 'GitHub Copilot does not offer Ferretry fast mode',
              code: 'unservable_model',
            };
          return { allow: true };
        },
      },
    };
  },
});

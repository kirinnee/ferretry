import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { DSH_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { dshHarness } from './harness.ts';
import { dshStartRefusal } from './lib/start.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(DSH_CONFIG) ?? {});
    return {
      // How this harness's ferrets' questions are met, told to the ACP runner before it listens: it asks this at each question of an agent
      // it joined again after a restart (a run file never holds it), so a setting changed meanwhile counts and none said means ask.
      beforeListen: async () => {
        ctx.uses.acp
          .current()
          ?.permissionsFor?.('dsh', () => (config().permissionMode === 'skip' ? 'allow-once' : 'ask'));
      },
      hooks: {
        'harnesses:dsh': dshHarness(ctx.kernel, config, () => ctx.uses.acp.current()),
        'start.decide': async input => {
          if (input.harness !== 'dsh') return { allow: true };
          const refusal = await dshStartRefusal(input, ctx.uses.logins.current());
          return refusal === undefined ? { allow: true } : { allow: false, ...refusal };
        },
      },
    };
  },
});

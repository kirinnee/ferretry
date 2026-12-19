import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { DSH_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { dshHarness } from './harness.ts';
import { dshStartRefusal } from './lib/start.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(DSH_CONFIG) ?? {});
    return {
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

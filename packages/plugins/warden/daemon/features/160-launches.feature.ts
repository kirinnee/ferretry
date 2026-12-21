import type { WardenContext, WardenBindings } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

function register({
  late,
  launches,
}: Pick<WardenContext, 'launches'> & {
  readonly late: Pick<WardenBindings, 'liveness' | 'stopCheck' | 'loop' | 'service'>;
}) {
  const port: Partial<WardenApi> = {
    launched: ferret => {
      launches.launched(ferret);
      late.liveness.launched(ferret);
      late.stopCheck.launched(ferret);
      // Durable too, so an episode begun on an earlier launch is never acted on after a restart: counted inside the sweep chain.
      void late.loop.exclusive(async () => await late.service.noteLaunch(ferret)).catch(() => undefined);
    },
  };
  return { bindings: {}, port };
}

export default {
  id: 'launches',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

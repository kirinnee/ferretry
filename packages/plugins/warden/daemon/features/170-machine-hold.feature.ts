import type { WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({ kernel, machineReadingNotice }: Pick<WardenContext, 'kernel' | 'machineReadingNotice'>) {
  const syncMachineReading = () => machineReadingNotice.sync(kernel.loop?.machineHold?.()).catch(() => undefined);

  return { bindings: { syncMachineReading } };
}

export default {
  id: 'machine-hold',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

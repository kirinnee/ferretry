import type { LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { FORWARDER_NO_PROXY, FORWARDER_PROXY_ENV, FORWARDER_USER, type MachineSwitch } from '../../contract/index.ts';

/** Whether the machine switch is on for what ferrets start. `scope` is the one place that grows (daemon traffic, later). */
const routesFerrets = (machine: MachineSwitch): boolean => machine.via !== 'off' && machine.scope.includes('ferrets');

/**
 * `launch.parts`: while the machine switch routes ferrets, every ferret (and so every job and terminal it starts) is given
 * the forwarder as its proxy, and `NO_PROXY` for the machine itself. With the switch off or `ferrets` out of its scope it
 * adds nothing. It is `required`: a launch that cannot start the forwarder is refused, never started around the proxy.
 * The soft route only: a tool that ignores these variables is not stopped here (the hard route is the next piece).
 */
export const machineProxyLaunchPart = (
  machine: () => MachineSwitch,
  forwarder: () => Promise<{ readonly port: number; readonly token: string }>,
): LaunchPartSource => ({
  required: true,
  parts: async () => {
    if (!routesFerrets(machine())) return [];
    const { port, token } = await forwarder();
    const url = `http://${FORWARDER_USER}:${token}@127.0.0.1:${port}`;
    const env = Object.fromEntries(FORWARDER_PROXY_ENV.map(name => [name, url]));
    return [{ kind: 'env', env: { ...env, NO_PROXY: FORWARDER_NO_PROXY, no_proxy: FORWARDER_NO_PROXY } }];
  },
});

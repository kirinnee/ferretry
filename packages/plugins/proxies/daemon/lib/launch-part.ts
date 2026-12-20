import type { LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { FORWARDER_NO_PROXY, FORWARDER_PROXY_ENV, FORWARDER_USER, type MachineSwitch } from '../../contract/index.ts';

/** Whether the machine switch is on for what ferrets start. `scope` is the one place that grows (daemon traffic, later). */
const routesFerrets = (machine: MachineSwitch): boolean => machine.via !== 'off' && machine.scope.includes('ferrets');

/**
 * The proxy environment of what ferrets start NOW: while the machine switch routes ferrets, the forwarder as the proxy and
 * `NO_PROXY` for the machine itself; with the switch off or `ferrets` out of its scope, nothing (and the forwarder is not
 * started). One place for it, so a ferret's own launch and the terminals and jobs a ferret opens read the same answer.
 */
export const machineProxyEnvironment = async (
  machine: () => MachineSwitch,
  forwarder: () => Promise<{ readonly port: number; readonly token: string }>,
): Promise<Readonly<Record<string, string>>> => {
  if (!routesFerrets(machine())) return {};
  const { port, token } = await forwarder();
  const url = `http://${FORWARDER_USER}:${token}@127.0.0.1:${port}`;
  const env = Object.fromEntries(FORWARDER_PROXY_ENV.map(name => [name, url]));
  return { ...env, NO_PROXY: FORWARDER_NO_PROXY, no_proxy: FORWARDER_NO_PROXY };
};

/**
 * `launch.parts`: while the machine switch routes ferrets, every ferret is given the forwarder as its proxy, and `NO_PROXY`
 * for the machine itself. The terminals and jobs a ferret opens are NOT its children (the daemon's tmux server starts
 * them), so Terminals asks `ProxiesApi.ferretEnvironment()` for the same answer. With the switch off or `ferrets` out of
 * its scope it adds nothing. It is `required`: a launch that cannot start the forwarder is refused, never started around the proxy.
 * The soft route only: a tool that ignores these variables is not stopped here (the hard route is the next piece).
 */
export const machineProxyLaunchPart = (
  machine: () => MachineSwitch,
  forwarder: () => Promise<{ readonly port: number; readonly token: string }>,
): LaunchPartSource => ({
  required: true,
  parts: async () => {
    const env = await machineProxyEnvironment(machine, forwarder);
    return Object.keys(env).length === 0 ? [] : [{ kind: 'env', env }];
  },
});

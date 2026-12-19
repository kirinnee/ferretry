import type { StatePort } from '@ferretry/kernel/contract';
import type { ProxiesApi, ProxyResolution } from '@ferretry/plugin-proxies/contract';
import { type BrowserProxyMode, type BrowsersConfig, PROXY_LAST_FILE } from '../../contract/index.ts';
import { BrowserControlError } from '../worker/control/policy.ts';
import { proxyEndpoint, type ResolvedBrowserProxy } from './endpoint.ts';
import type { ProxyProbe } from './proxy-test.ts';
import { type PoolMember, pickPoolProxy } from './pool-picker.ts';

export interface PoolRoutingPorts {
  /** `browsers.yaml` in effect, read at every launch. */
  readonly config: () => BrowsersConfig | undefined;
  /** Proxies' port: the pool, resolved, secrets revealed only here. */
  readonly proxies: () => ProxiesApi | undefined;
  readonly state: Pick<StatePort, 'update'>;
  /** Whether a proxy answers: one probe through it. */
  readonly probe: ProxyProbe;
}

const reasonOf = (resolution: Extract<ProxyResolution, { ok: false }>): string =>
  `needs the secret ${resolution.unusable.secret}, which this machine does not hold`;

/**
 * WHICH POOL PROXY AN IDENTITY'S BROWSER GOES THROUGH, AT EACH LAUNCH (docs/proxies.md, "Browser profiles").
 *
 * The pool is OFF until the owner turns it on for an identity: it applies only to an identity whose `browsers.yaml`
 * names `proxyMode` or `pool`. An identity with neither goes exactly as before the pool existed (its own `proxy:`,
 * else the machine's, else direct), whatever `proxies.yaml` holds. An identity's own `proxy:` still wins. Secrets
 * arrive only through Proxies' port. For an identity that opted in, a launch that has to wait (Proxies off, pool empty,
 * its proxy gone or down) refuses with the sentence; it never goes direct or to another address.
 */
export class PoolRouting {
  constructor(private readonly ports: PoolRoutingPorts) {}

  /** `undefined` when the pool is not this identity's route (the caller falls back to its own or the machine's proxy). */
  async route(identity: string): Promise<ResolvedBrowserProxy | undefined> {
    const config = this.ports.config();
    const setting = config?.identities?.[identity];
    if (setting === undefined || setting.proxy !== undefined) return undefined;
    if (setting.proxyMode === undefined && setting.pool === undefined) return undefined;
    const proxies = this.ports.proxies();
    if (proxies === undefined)
      throw new BrowserControlError(
        'launch_failed',
        `The ${identity} browser uses the proxy pool, and the Proxies plugin is off. It waits and will not go direct. Turn Proxies on, or remove proxyMode and pool from browsers.yaml.`,
      );
    const pool = await proxies.pool();
    const mode: BrowserProxyMode = setting.proxyMode ?? 'sticky';
    const resolved = new Map(pool.map(entry => [entry.ok ? entry.proxy.name : entry.unusable.name, entry]));
    const members: PoolMember[] = [...resolved.entries()].map(([name, entry]) =>
      entry.ok ? { name, usable: true } : { name, usable: false, why: reasonOf(entry) },
    );
    const pick = await pickPoolProxy({
      identity,
      mode,
      named: setting.pool,
      last: await this.last(identity),
      members,
      alive: async name => await this.alive(resolved.get(name)),
    });
    if (pick.kind === 'wait') throw new BrowserControlError('launch_failed', pick.sentence);
    const entry = resolved.get(pick.name);
    if (entry === undefined || !entry.ok)
      throw new BrowserControlError('launch_failed', `The proxy "${pick.name}" is gone.`);
    await this.ports.state.update(PROXY_LAST_FILE, current => ({ ...current, [identity]: pick.name }));
    const { proxy } = entry;
    return {
      setting: {
        url: proxy.url,
        bypass: [],
        ...(proxy.credentials === undefined
          ? {}
          : {
              username: `\${secret:${proxy.credentials.username.name}}`,
              password: `\${secret:${proxy.credentials.password.name}}`,
            }),
      },
      ...(proxy.credentials === undefined
        ? {}
        : {
            credentials: {
              username: proxy.credentials.username.reveal(),
              password: proxy.credentials.password.reveal(),
            },
          }),
    };
  }

  private async last(identity: string): Promise<string | undefined> {
    let last: string | undefined;
    await this.ports.state.update(PROXY_LAST_FILE, current => {
      last = current?.[identity];
      return current ?? {};
    });
    return last;
  }

  private async alive(entry: ProxyResolution | undefined): Promise<boolean> {
    if (entry === undefined || !entry.ok) return false;
    const { proxy } = entry;
    const outcome = await this.ports.probe.run({
      endpoint: proxyEndpoint(proxy.url),
      ...(proxy.credentials === undefined
        ? {}
        : {
            credentials: {
              username: proxy.credentials.username.reveal(),
              password: proxy.credentials.password.reveal(),
            },
          }),
    });
    return outcome.ok;
  }
}

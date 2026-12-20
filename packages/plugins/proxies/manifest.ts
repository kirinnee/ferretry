import { LaunchParts } from '@ferretry/core-ferrets/contract';
import { cap, GatePort } from '@ferretry/core-gate/contract';
import { VaultPort } from '@ferretry/core-vault/contract';
import { definePlugin, route, settingsTab, verb } from '@ferretry/kernel/manifest';
import { RemotesPort } from '@ferretry/plugin-remotes/contract';
import { PROXIES_CONFIG_DEF, PROXIES_FORWARDER, PROXY_SECRET_PREFIX, ProxiesPort } from './contract/index.ts';

/**
 * Proxies: the pool of proxies and the machine switch, in `proxies.yaml` (docs/proxies.md). It owns the facts and
 * resolves them; Browsers' pool (X3) and the machine forwarder (X4) read them through the port. It has no route and no
 * verb: nothing it holds can be read out, because a credential is only ever a `${secret:PROXY_…}` reference.
 *
 * `secretPrefixes: ['PROXY_']` is the one kernel widening it needs: each proxy of the pool names its own pair
 * (`PROXY_US1_USER`), which a fixed `secrets` list cannot say. Only `kernel.secrets.resolve` reads it, and only for a
 * name this plugin's OWN file names and the owner confirmed.
 */
export default definePlugin({
  id: 'proxies',
  title: 'Proxies',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  provides: { proxies: ProxiesPort },
  /**
   * Both optional. Remotes: the worker machines to push the machine switch to (docs/proxies.md, "Worker machines"). Gate: the audit
   * record that a proxy's sign-in is sent to a worker, written BEFORE it goes; without it no sign-in is sent.
   */
  uses: { remotes: RemotesPort, gate: GatePort },
  actions: {
    routes: [
      route('DELETE /v1/proxies/workers/:worker', {
        naturallyIdempotent: 'removing the same worker approval again leaves the approved set unchanged',
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'a tightening saved through the kernel config writer; no secret is read or sent' },
        guard: { none: 'only removes a worker approval; adding one still uses the held-edit passkey act' },
      }),
      // A person's read of what the owner configured: addresses, names and whether a secret is stored; never a value.
      route('GET /v1/proxies', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'a read' },
        guard: { none: 'proxy addresses and secret names only; no value is ever read' },
      }),
    ],
    cli: [
      verb('proxies', {
        summary: 'show the pool of proxies and the machine switch (addresses and secret names, never a value)',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
    ],
  },
  // Settings › Proxy files a proxy's sign-in through the Vault's own secret route (`POST /v1/secrets`), so the Vault is a need.
  needs: { vault: VaultPort },
  ui: { settings: [settingsTab('proxy', { icon: 'globe', group: 'tools', label: 'Proxies', order: 56 })] },
  data: { config: [PROXIES_CONFIG_DEF], state: [PROXIES_FORWARDER] },
  /** What a launch says about the machine proxy: the forwarder as every ferret's proxy while the switch routes `ferrets`. */
  hooks: { takes: [{ hook: LaunchParts }] },
  permissions: { secretPrefixes: [PROXY_SECRET_PREFIX] },
});

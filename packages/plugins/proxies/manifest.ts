import { LaunchParts } from '@ferretry/core-ferrets/contract';
import { cap, GatePort } from '@ferretry/core-gate/contract';
import { VaultPort } from '@ferretry/core-vault/contract';
import { definePlugin, route, settingsTab, verb } from '@ferretry/kernel/manifest';
import {
  PROXIES_CONFIG_DEF,
  PROXIES_FILED,
  PROXIES_FORWARDER,
  PROXY_AUDIT,
  PROXY_SECRET_PREFIX,
  ProxiesPort,
} from './contract/index.ts';

/**
 * Proxies: the pool of proxies and the machine switch, in `proxies.yaml` (docs/proxies.md). It owns the facts and
 * resolves them; Browsers' pool (X3) and the machine forwarder (X4) read them through the port. Nothing it holds can be read out, because
 * a credential is only ever a `${secret:PROXY_…}` reference; its one write is `POST /v1/proxies/:name/sign-in`, which files a sign-in for a
 * proxy that is in effect (create-only, so a secret already held is never replaced) and takes it back when the proxy is removed.
 *
 * `secretPrefixes: ['PROXY_']` is the one kernel widening it needs: each proxy of the pool names its own pair
 * (`PROXY_US1_USER`), which a fixed `secrets` list cannot say. Only `kernel.secrets.resolve` reads it, and only for a
 * name this plugin's OWN file names and the owner confirmed. `createSecrets` is the second: the sign-in is filed with the Vault's
 * create-only write and taken back by name only while the Vault's own ledger says this plugin filed it.
 */
export default definePlugin({
  id: 'proxies',
  title: 'Proxies',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  provides: { proxies: ProxiesPort },
  actions: {
    routes: [
      // A person's read of what the owner configured: addresses, names and whether a secret is stored; never a value.
      route('GET /v1/proxies', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'a read' },
        guard: { none: 'proxy addresses and secret names only; no value is ever read' },
      }),
      route('POST /v1/proxies/:name/sign-in', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('secrets', 'configure'),
        noStore: true,
        audit: { record: PROXY_AUDIT.signInFiled },
        naturallyIdempotent: 'filing the same sign-in again for the same proxy answers filed and changes nothing',
        guard: { none: 'answers one fixed word; the username and password go in and never come back' },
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
  // Settings › Proxy files a proxy's sign-in through this plugin's own route, which writes it with the Vault's create-only call; Gate records it.
  needs: { vault: VaultPort, gate: GatePort },
  ui: { settings: [settingsTab('proxy', { icon: 'globe', group: 'tools', label: 'Proxies', order: 56 })] },
  data: { config: [PROXIES_CONFIG_DEF], state: [PROXIES_FORWARDER, PROXIES_FILED] },
  /** What a launch says about the machine proxy: the forwarder as every ferret's proxy while the switch routes `ferrets`. */
  hooks: { takes: [{ hook: LaunchParts }] },
  permissions: { secretPrefixes: [PROXY_SECRET_PREFIX], createSecrets: true },
});

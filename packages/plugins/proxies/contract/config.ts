import { type ConfigDef, defineConfig } from '@ferretry/kernel/contract';
import { proxiesLoosens } from './config-loosens.ts';
import { ProxiesFileSchema } from './wire.ts';

/** `proxies.yaml` (docs/proxies.md). */
export const PROXIES_CONFIG = defineConfig({
  file: 'proxies.yaml',
  schema: ProxiesFileSchema,
  axis: 'configure',
  loosens: proxiesLoosens,
});
/** The manifest takes the def widened (a `ConfigDef`'s shape is invariant). */
export const PROXIES_CONFIG_DEF = PROXIES_CONFIG as ConfigDef;

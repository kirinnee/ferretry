import type { FerretsFeature } from './types.ts';

/** Plugins that keep per-ferret caches need committed lineage, including archived ferrets, never the live roster. */
export default {
  id: 'retention-standing',
  register: context => ({ port: { retentionStanding: context.retentionStanding } }),
} satisfies FerretsFeature;

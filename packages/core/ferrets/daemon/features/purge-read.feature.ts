import type { FerretsFeature } from './types.ts';

/** A positive deletion fact for owners cleaning their own per-ferret files after a missed purge notice. */
export default {
  id: 'purge-read',
  register: f => ({
    port: {
      purgeDone: async ferret => {
        try {
          await f.storeLoaded;
          if (!(await f.lineageFlush())) return undefined;
          return f.registry.lineage.get(ferret)?.purge === 'done';
        } catch {
          return undefined;
        }
      },
    },
  }),
} satisfies FerretsFeature;

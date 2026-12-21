import type { WardenFeature } from './types.ts';

/** The monitor owns the three checks; hook reports only extend its grace. */
export default {
  id: 'three-checks',
  register: ({ late }) => ({ port: { compacted: (ferret, phase) => late.liveness.compacted(ferret, phase) } }),
} satisfies WardenFeature;

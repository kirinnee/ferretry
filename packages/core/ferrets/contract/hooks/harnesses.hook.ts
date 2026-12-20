import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { HARNESS_PLUGIN_IDS, HarnessPluginKeySchema } from '../ids.ts';
import type { Harness } from '../kinds.ts';

export const Harnesses = defineHook('harnesses', {
  mode: 'provide',
  key: HarnessPluginKeySchema,
  value: z.custom<Harness>(),
  takers: HARNESS_PLUGIN_IDS,
});

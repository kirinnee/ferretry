import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { Harness } from '../kinds.ts';

export interface AcpHarnessDirectory {
  keys(): readonly string[];
  resolve(key: string): Harness | undefined;
}

/** One static typed port, with ACP as its sole provider. There is no general dynamic Harnesses hook. */
export const AcpHarnesses = defineHook('harnesses.acp', {
  mode: 'provide',
  key: z.literal('acp'),
  value: z.custom<AcpHarnessDirectory>(),
  takers: ['acp'],
});

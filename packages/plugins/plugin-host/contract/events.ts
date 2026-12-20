import { defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * The plugin list changed (a plugin started, switched to a new version, parked, stopped, removed, or one is waiting for
 * a yes): every open app re-reads `GET /v1/plugins/list`. It names nothing: the list is the truth.
 */
export const PluginListChanged = defineEvent(
  'plugin-host.list-changed',
  z.strictObject({ generation: z.number().int().nonnegative() }),
);

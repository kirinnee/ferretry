import { z } from 'zod';
import { policyRef } from '@ferretry/kernel/contract';

export { AddedCommandSchema, AddedCommandListSchema, CommandAnswerSchema } from '@ferretry/kernel/contract';

/** Fixed kernel-tool-door bridges. Names of added plugins are data, never a new unguarded entry point. */
export const PluginToolsListInput = z.strictObject({});
export const PLUGIN_HOOK_AUDIT = policyRef('audit', 'plugin.hook');
export const PluginToolCallInput = z.strictObject({
  name: z.string().min(1).max(100),
  input: z.json().default({}),
});

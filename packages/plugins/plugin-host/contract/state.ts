import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { ClientHashSchema, PluginHostIdSchema } from './wire.ts';

/**
 * THE APPROVED HASH PER PLUGIN (docs/code-plugins.md): the one record that decides what may run. A plugin whose folder
 * hashes to anything else is waiting for the owner. The file is the daemon's own, `0600`, in its private state folder;
 * nothing but an approval written by an owner's act ever adds to it.
 */
export const ApprovedPluginSchema = z.strictObject({
  version: z.string().min(1).max(64),
  hash: ClientHashSchema,
  approvedAt: InstantSchema,
});
export type ApprovedPlugin = z.infer<typeof ApprovedPluginSchema>;

export const ApprovedFileSchema = z.strictObject({ plugins: z.record(PluginHostIdSchema, ApprovedPluginSchema) });
export type ApprovedFile = z.infer<typeof ApprovedFileSchema>;

export const PLUGIN_APPROVED = defineState({
  name: 'approved',
  path: 'plugin-host/approved.json',
  store: 'json',
  format: 1,
  schema: ApprovedFileSchema,
  maxBytes: 1024 * 1024,
  // An unreadable record means nothing is approved: no added plugin runs until the owner says yes again. Never the other way.
  onDamaged: {
    narrower:
      'a damaged approval record reads as nothing approved, so no added plugin runs until the owner approves again',
  },
});

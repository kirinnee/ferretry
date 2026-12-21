import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { ClientHashSchema, PluginHostIdSchema } from './wire.ts';

/**
 * THE APPROVED HASH PER PLUGIN (docs/code-plugins.md): the one record that decides what may run. A plugin whose folder
 * hashes to anything else is waiting for the owner. The file is the daemon's own, `0600`, in its private state folder;
 * nothing but an approval written by an owner's act ever adds to it.
 */
/**
 * THE VERSION THAT HAS PROVEN ITSELF: the last one whose daemon half said `ready` and whose client half was built and kept.
 * `approved` is the owner's latest yes and may not have started yet (or may have failed); `running` is what a restart
 * starts FIRST, so a version that never proved itself can never take the place of one that did. `clientHash` is the SHA-256
 * of the client bundle kept beside the copy: it is what is served at boot, and bytes that do not hash to it are not served.
 */
export const RunningPluginSchema = z.strictObject({
  version: z.string().min(1).max(64),
  hash: ClientHashSchema,
  clientHash: ClientHashSchema.optional(),
  daemonHash: ClientHashSchema.optional(),
});
export type RunningPlugin = z.infer<typeof RunningPluginSchema>;

export const ApprovedPluginSchema = z.strictObject({
  version: z.string().min(1).max(64),
  hash: ClientHashSchema,
  approvedAt: InstantSchema,
  /**
   * The SHA-256 of each half’s BUILT file, written as soon as the build at the approval succeeded: the built files are what
   * runs and what is served, byte for byte, so a restart reads them back and checks them against these and never builds.
   * Absent: that half was not built (it does not exist, or its build failed and the row says why).
   */
  clientHash: ClientHashSchema.optional(),
  daemonHash: ClientHashSchema.optional(),
  running: RunningPluginSchema.optional(),
});
export type ApprovedPlugin = z.infer<typeof ApprovedPluginSchema>;

/** Hashes the owner said no to, per plugin (newest last): a restart must not ask about each of them again. */
export const REJECTED_PER_PLUGIN = 20;
export const ApprovedFileSchema = z.strictObject({
  plugins: z.record(PluginHostIdSchema, ApprovedPluginSchema),
  rejected: z.record(PluginHostIdSchema, z.array(ClientHashSchema).max(REJECTED_PER_PLUGIN)).default({}),
});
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

/** Download provenance survives a crash before Registry commits its receipt; it never grants execution approval. */
export const RegistryPluginOriginSchema = z.strictObject({
  id: PluginHostIdSchema,
  publisher: z.string().min(1).max(256),
  item: z.string().min(1).max(128),
  version: z.number().int().positive(),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
});
export type RegistryPluginOrigin = z.infer<typeof RegistryPluginOriginSchema>;
export const PLUGIN_REGISTRY_ORIGINS = defineState({
  name: 'registry-origins',
  path: 'plugin-host/registry-origins.json',
  store: 'json',
  format: 1,
  schema: z.record(PluginHostIdSchema, RegistryPluginOriginSchema),
  maxBytes: 1024 * 1024,
  onDamaged: { narrower: 'a damaged origin record refuses registry writes and publishing until it is repaired' },
});

/**
 * Plugins parked ON PURPOSE, with the sentence the owner reads (a publisher withdrew it; a publisher was blocked). A plugin
 * here is never started, whatever its approval says, until the hold is released or the plugin is removed.
 */
export const PLUGIN_HOLDS = defineState({
  name: 'holds',
  path: 'plugin-host/holds.json',
  store: 'json',
  format: 1,
  schema: z.record(PluginHostIdSchema, z.string().min(1).max(280)),
  maxBytes: 1024 * 1024,
  // An unreadable record starts nothing held: the narrower reading is the opposite, so a damaged file refuses every start.
  onDamaged: { narrower: 'a damaged hold record is not trusted, so the daemon reports it and starts no held plugin' },
});

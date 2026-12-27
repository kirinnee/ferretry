import { type Brand, KEBAB_NAME } from '@ferretry/std';
import { z } from 'zod';

/** A subsystem id: kebab-case, unique; also its state folder, log scope, route prefix and CLI noun (§3.2). */
export type PluginId = Brand<string, 'PluginId'>;
export const PluginIdSchema = z
  .string()
  .regex(KEBAB_NAME)
  .max(40)
  .transform(value => value as PluginId);

/** The core pieces (§2.2): the five and the Mailbox. Only these may provide a kernel-bound port or offer a security-path decide hook. */
export const CORE_IDS = ['kernel', 'gate', 'asks', 'vault', 'ferrets', 'mailbox'] as const;
export type CoreId = (typeof CORE_IDS)[number];

/**
 * The plugins the `work` switch owns (`config/plugins.yaml`): Board, Agenda and Topics (a home from before with no `work: on` line has none of the three; a NEW home is given the line by its first start, and any
 * of them can still be turned off by its own line). Loops has no plugin in 5.0 (the v4 loop engine was skipped);
 * its slot is reserved here, so it joins the list when it exists and rides the same switch. Here because `fy` names them
 * when one is off, and it reaches another package only through its contract.
 */
export const WORK_PLUGINS: readonly string[] = ['board', 'agenda', 'topics'];

/**
 * Plugins that were a part of Asks before they became plugins of their own. An accepted set an older build wrote does not name them, and
 * a boot that falls back on that set keeps them ON unless the owner's own line says `off`: no home loses one by an update (the rows are
 * still there when it is switched on again). Any other plugin missing from that set stays off, as before.
 */
export const SPLIT_OUT_PLUGINS: readonly string[] = ['topics'];

/**
 * The kinds of item a plugin's items can be (`permissions.spawn: [{ items: 'mcp' }]`, a config collection's
 * `itemKind`). Here because a contract names it (`defineConfig`); the manifest re-exports it.
 */
export type ItemKind =
  | 'mcp'
  | 'skill'
  | 'shell'
  | 'recipe'
  | 'instruction'
  | 'layout'
  | 'theme'
  | 'runtime'
  | 'endpoint';

/** The plugin API major this kernel accepts; exactly one (§3.2, §9). */
export const PLUGIN_API = 5 as const;
export type PluginApi = typeof PLUGIN_API;

/** A ferret's id, minted by Ferrets. The kernel only carries it (spawn limits, work folders, actor stamps). */
export type FerretId = Brand<string, 'FerretId'>;

/**
 * The device id or member key id whose key signed a session's transcript (§7.1).
 * A Catalogs member session names the member KEY id (today's SessionMember.keyId),
 * so tracking, unlocking and revoking apply to that key individually.
 */
export type HolderId = Brand<string, 'HolderId'>;

/** One sealed session on the session layer. */
export type SessionId = Brand<string, 'SessionId'>;

/** A carrier key under the kernel's `carriers` hook: `direct`, `relay`, `tunnel`, `webrtc`. */
export type CarrierKey = Brand<string, 'CarrierKey'>;

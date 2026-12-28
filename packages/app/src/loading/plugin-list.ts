import { registrySignedBytes } from '@ferretry/kernel/wire';
import { canonicalJson, InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { fromBase64UrlFixed } from '../session/wire/binary.ts';
import { ED25519_SIGNATURE_BYTES, ED25519_SPKI_BYTES } from '../session/wire/constants.ts';
import type { RelayCrypto } from '../session/wire/crypto.ts';
import { publicKeyMatchesDaemonId } from '../session/wire/identity.ts';

/**
 * THE DAEMON'S SIGNED PLUGIN LIST, as this app reads it (docs/code-plugins.md § The list; the daemon half is Plugin Host's
 * `GET /v1/plugins/list`). One list for built-in AND added plugins: id, version, where it came from, its state and the
 * hash of its client half. The schema mirrors the daemon's wire document exactly (strict: an unknown field is a damaged
 * list), so what is verified is what was signed.
 *
 * NEVER TRUST THE KEY THE LIST CARRIES. `publicKey` travels with the list it signs, so whoever could forge the list could
 * forge the key. A list is believed only when (1) the key hashes to the daemon id THIS DEVICE PAIRED WITH, (2) the
 * document names that same daemon, and (3) the signature verifies over `registrySignedBytes('plugin-list', …)`: the
 * catalog signer's own label, so no other signature the daemon's identity makes can be replayed as a list.
 */

const ClientHashSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/** The plugin states the daemon lists. */
const LIST_STATES = ['running', 'pending-approval', 'parked', 'stopped'] as const;

const RouteKeySchema = z
  .string()
  .max(300)
  .regex(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S*$/u);

/**
 * THE CLIENT-CAPABILITY DESCRIPTOR: what one built-in package declares at the version this daemon runs, each listing only
 * its own keys and naming the packages it consumes. Signed with the list, so it is as true as the list is.
 */
const ClientBridgesSchema = z.strictObject({
  consumes: z.array(z.string().min(1).max(40)).max(200),
  routes: z.array(RouteKeySchema).max(1000),
  sockets: z.array(RouteKeySchema).max(100),
  events: z.array(z.string().min(1).max(128)).max(200),
});

export const PluginListEntrySchema = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u)
    .max(40),
  version: z.string().min(1).max(64),
  origin: z.enum(['in-tree', 'added']),
  core: z.boolean(),
  chatSet: z.boolean(),
  state: z.enum(LIST_STATES),
  reason: z.string().min(1).max(500).optional(),
  client: z
    .strictObject({
      hash: ClientHashSchema,
      url: z.string().regex(/^\/v1\/plugins\/[a-z][a-z0-9-]*\/client\/[0-9a-f]{64}\.js$/u),
    })
    .optional(),
  // An older daemon still sends it; this daemon's list does not. Kept so that older list is still read.
  bridges: ClientBridgesSchema.optional(),
});

export type PluginListEntry = z.infer<typeof PluginListEntrySchema>;

const SignedDocumentSchema = z.strictObject({
  daemonId: z.string().min(1).max(200),
  signedAt: InstantSchema,
  entries: z.array(PluginListEntrySchema).max(1000),
});

const PluginListSchema = SignedDocumentSchema.extend({
  publicKey: z.string().min(1).max(200),
  signature: z.string().min(1).max(200),
});

/** A list that passed every check: the entries, and when the daemon signed it. */
export interface VerifiedPluginList {
  readonly daemonId: string;
  readonly signedAt: string;
  readonly entries: readonly PluginListEntry[];
}

export type ListVerdict =
  | { readonly ok: true; readonly list: VerifiedPluginList }
  /** `why` is one sentence an owner can read to a person helping; never the body. */
  | { readonly ok: false; readonly why: string };

const refuse = (why: string): ListVerdict => ({ ok: false, why });

/**
 * Reads `body` as the list the daemon `pairedDaemon` (the id this device paired with) signed. Total: every failure is a
 * `{ ok: false, why }`, and none of them lets a single entry through.
 */
export async function verifyPluginList(body: unknown, pairedDaemon: string, crypto: RelayCrypto): Promise<ListVerdict> {
  const parsed = PluginListSchema.safeParse(body);
  if (!parsed.success) return refuse('the plugin list this daemon sent could not be read');
  const { publicKey, signature, ...document } = parsed.data;
  if (document.daemonId !== pairedDaemon) return refuse('the plugin list names another daemon than the one paired');
  if (new Set(document.entries.map(entry => entry.id)).size !== document.entries.length)
    return refuse('the plugin list names one plugin twice');
  const key = fromBase64UrlFixed(publicKey, ED25519_SPKI_BYTES);
  const sig = fromBase64UrlFixed(signature, ED25519_SIGNATURE_BYTES);
  if (key === null || sig === null) return refuse('the plugin list carries a damaged key or signature');
  // The key is the daemon this device paired with, or the signature below proves nothing.
  if (!(await publicKeyMatchesDaemonId(crypto, key, pairedDaemon)))
    return refuse('the plugin list is signed by a key that is not the daemon this device paired with');
  const canonical = canonicalJson(document);
  if (!canonical.ok) return refuse('the plugin list could not be written in its signed form');
  const digest = await crypto.sha256(new TextEncoder().encode(canonical.text));
  if (!(await crypto.verifyEd25519(key, sig, registrySignedBytes('plugin-list', digest))))
    return refuse('the plugin list signature does not verify');
  return { ok: true, list: { daemonId: document.daemonId, signedAt: document.signedAt, entries: document.entries } };
}

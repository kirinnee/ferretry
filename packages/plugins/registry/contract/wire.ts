/**
 * Registries' wire (§2.1): ids and the views other subsystems and the app read, copied field for field from today's
 * `packages/protocol/src/lib/{shared-registry,registry-member,shared-registry-link,registry-install}.ts`. The signed
 * document, draft, member-name and install-preview schemas are copied by the port with the code that answers them.
 *
 * A SHARE CODE IS A LIVE CREDENTIAL, like a pairing code: never logged, never persisted outside its hash.
 */
import { z } from 'zod';

// ─── ids ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const SharedRegistryIdSchema = z.string().regex(/^cat_[A-Za-z0-9_-]{22}$/u, 'invalid registry id');
export type SharedRegistryId = z.infer<typeof SharedRegistryIdSchema>;

export const SharedRegistryItemIdSchema = z.string().regex(/^itm_[A-Za-z0-9_-]{22}$/u, 'invalid registry item id');
export type SharedRegistryItemId = z.infer<typeof SharedRegistryItemIdSchema>;

export const RegistryMemberIdSchema = z.string().regex(/^mbr_[A-Za-z0-9_-]{22}$/u, 'invalid member id');
export type RegistryMemberId = z.infer<typeof RegistryMemberIdSchema>;

export const RegistryMemberKeyIdSchema = z.string().regex(/^mk_[A-Za-z0-9_-]{22}$/u, 'invalid member key id');
export type RegistryMemberKeyId = z.infer<typeof RegistryMemberKeyIdSchema>;

export const RegistryShareIdSchema = z.string().regex(/^shr_[A-Za-z0-9_-]{22}$/u, 'invalid share id');
export type RegistryShareId = z.infer<typeof RegistryShareIdSchema>;

/** A live credential: redeemed once by `POST /v1/shared/redeem`. Never logged. */
export const RegistryShareCodeSchema = z
  .string()
  .regex(/^fy_share_[A-Za-z0-9_-]{22}$/u, 'invalid share code')
  .brand<'RegistryShareCode'>();
export type RegistryShareCode = z.infer<typeof RegistryShareCodeSchema>;

export const RegistryLinkIdSchema = z.string().regex(/^lnk_[A-Za-z0-9_-]{22}$/u, 'invalid link id');
export const LinkBundleIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/u, 'invalid link bundle id');

export const RegistryInstallPreviewIdSchema = z
  .string()
  .regex(/^cip_[A-Za-z0-9_-]{22}$/u, 'invalid install preview id');
export const RegistryInstallIdSchema = z.string().regex(/^cin_[A-Za-z0-9_-]{22}$/u, 'invalid install id');
export type RegistryInstallId = z.infer<typeof RegistryInstallIdSchema>;

// ─── items and signatures ─────────────────────────────────────────────────────────────────────────────────────────

export const RegistryDigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/u, 'expected sha256:<64 hex digits>');
export type RegistryDigest = z.infer<typeof RegistryDigestSchema>;

export const REGISTRY_PUBLISHED_KINDS = ['mcp', 'skill', 'tool', 'plugin'] as const;
export const REGISTRY_ITEM_KINDS = [...REGISTRY_PUBLISHED_KINDS, 'artifact'] as const;
export const RegistryItemKindSchema = z.enum(REGISTRY_ITEM_KINDS);
export type RegistryItemKind = z.infer<typeof RegistryItemKindSchema>;

export const RegistryHarnessSchema = z.enum(['claude', 'codex', 'generic']);

const base64UrlOf = (bytes: number) => {
  const length = Math.ceil((bytes * 4) / 3);
  return z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${length}}$`, 'u'), `expected ${bytes} bytes as base64url`);
};

/** The publisher's daemon identity (Ed25519 SPKI) and a signature over RFC 8785 canonical JSON. */
export const RegistrySpkiSchema = base64UrlOf(44);
export const RegistrySignatureSchema = base64UrlOf(64);

// ─── limits ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const MEMBER_JOIN_ATTEMPTS_PER_MINUTE = 10;
export const MEMBER_JOINS_PER_HOUR = 60;
export const REGISTRY_SHARES_LISTED_MAX = 500;

// ─── the read model other plugins see ─────────────────────────────────────────────────────────────────────────────

/** One pinned install of a registry item: what and which version, never the item's content. */
export const RegistryInstallSummarySchema = z.strictObject({
  id: RegistryInstallIdSchema,
  registry: SharedRegistryIdSchema,
  item: SharedRegistryItemIdSchema,
  kind: RegistryItemKindSchema,
  digest: RegistryDigestSchema,
});
export type RegistryInstallSummary = z.infer<typeof RegistryInstallSummarySchema>;

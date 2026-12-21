/**
 * MARKETPLACE SITES (docs/registry.md § Marketplace sites): a site, or a git repository, that serves the official MCP
 * registry's list answer at `<base>/v0.1/servers`, read as one more public list in Find, and the files this machine writes
 * so that its OWN MCP items can be served the same way. Nothing here carries an item's content or a secret.
 */
import { z } from 'zod';
import { RegistryFindListIdSchema } from '../find.ts';
import { HIDDEN_IN_LINE, SharedRegistryIdSchema } from './shared-registry.ts';

export const REGISTRY_SITES_PATH = '/v1/registry-sites' as const;
export const REGISTRY_SITE_PREVIEW_PATH = '/v1/registry-site/preview' as const;
/** `POST`: what a site would offer, read once before it is added (RG-15). Writes nothing and keeps nothing. */
export const REGISTRY_SITE_OFFERS_PATH = '/v1/registry-sites/offers' as const;

/** The honest line under every will-install list: what is listed is what lands on this machine, not what it does there. */
export const WILL_INSTALL_LINE = 'This lists what it installs, not what it does.';
/** Said over a site's list: adding it reads the site again, so what was shown is a sample, not the catalog added. */
export const SITE_OFFERS_NOTE = 'A first look at what this site lists today; it can change.';
/** The most offers one will-install list names; the rest are counted. */
export const SITE_OFFERS_SHOWN = 25;

/** Most sites one machine reads. Adding one past it is refused `sites_full`. */
export const REGISTRY_SITES_MAX = 16;
/** Most pages, and most rows in all, one read of a site follows. A site past either is read as far as that and says so. */
export const REGISTRY_SITE_MAX_PAGES = 20;
export const REGISTRY_SITE_MAX_ROWS = 5_000;
/** The most bytes of one page of a site, and the most seconds one page may take. */
export const REGISTRY_SITE_PAGE_BYTES = 2 * 1024 * 1024;
export const REGISTRY_SITE_PAGE_TIMEOUT_MS = 20_000;
/** The most addresses the person may paste: one line. */
export const REGISTRY_SITE_ADDRESS_MAX = 2_048;

/** A site's list id in Find: `site:` and twelve hex digits of its address. */
export const SiteListIdSchema = RegistryFindListIdSchema.regex(/^site:[0-9a-f]{12}$/u, 'a marketplace site list id');
export type SiteListId = z.infer<typeof SiteListIdSchema>;

export const AddRegistrySiteRequestSchema = z.strictObject({
  /** An `https://` address of a site (its folder, or the `v0.1/servers` file), or of a GitHub repository. */
  address: z.string().trim().min(1).max(REGISTRY_SITE_ADDRESS_MAX),
});
export type AddRegistrySiteRequest = z.infer<typeof AddRegistrySiteRequestSchema>;

/** Where a site stands, in the words Find's lists use. */
export const RegistrySiteStateSchema = z.enum(['reading', 'on', 'failed']);

export const RegistrySiteSchema = z.strictObject({
  id: SiteListIdSchema,
  /** The host (a GitHub repository: `github.com/owner/repo`). Never a name the site chose for itself. */
  name: z.string().min(1).max(80),
  /** The address that is read, without its query. */
  address: z.string().min(1).max(REGISTRY_SITE_ADDRESS_MAX),
  state: RegistrySiteStateSchema,
  rows: z.number().int().nonnegative(),
  /** The last read that worked. */
  readAt: z.iso.datetime({ offset: true }).optional(),
  /** Why it failed, or that it was read as far as its limits allow. */
  note: z.string().max(280).optional(),
});
export type RegistrySite = z.infer<typeof RegistrySiteSchema>;
export const RegistrySitesAnswerSchema = z.strictObject({
  sites: z.array(RegistrySiteSchema).max(REGISTRY_SITES_MAX),
});
export type RegistrySitesAnswer = z.infer<typeof RegistrySitesAnswerSchema>;

/** One item a site offers, as a person reads it. Everything is the site's own text, shown and never run. */
export const SiteOfferSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(200)
    .refine(text => !HIDDEN_IN_LINE.test(text), 'one plain line'),
  kind: z.literal('mcp'),
  version: z.string().min(1).max(64).optional(),
});
export type SiteOffer = z.infer<typeof SiteOfferSchema>;

/**
 * `POST /v1/registry-sites/offers`: the will-install list for an address, from the first page only. `total` counts the
 * usable servers on that page and `more` says another page exists, so the list never claims to be the whole site.
 */
export const SiteOffersSchema = z.strictObject({
  id: SiteListIdSchema,
  name: z.string().min(1).max(80),
  address: z.string().min(1).max(REGISTRY_SITE_ADDRESS_MAX),
  /** Already one of this machine's sites: adding it again is refused. */
  added: z.boolean(),
  offers: z.array(SiteOfferSchema).max(SITE_OFFERS_SHOWN),
  total: z.number().int().nonnegative(),
  more: z.boolean(),
});
export type SiteOffers = z.infer<typeof SiteOffersSchema>;

// ── making a site ────────────────────────────────────────────────────────────────────────────────

/** The files of a made site, by path from the chosen folder. `v0.1/servers` is the official path, with no ending. */
export const SITE_LIST_FILE = 'v0.1/servers' as const;
export const SITE_SIGNED_FILE = 'ferretry-registry.json' as const;
export const SITE_README_FILE = 'README.md' as const;
export const SITE_LEDGER_FILE = '.ferretry-site.json' as const;

/** The MCP registry's own namespace: nobody else publishes under it. */
const NAMESPACE = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,98}[a-zA-Z0-9])?$/u;
export const SiteNamespaceSchema = z
  .string()
  .trim()
  .regex(NAMESPACE, 'a reverse-DNS name such as io.github.yourname: letters, digits, dots and dashes')
  .refine(
    name => !/^io\.modelcontextprotocol(?:\.|$)/iu.test(name),
    'io.modelcontextprotocol is the official registry’s',
  );

export const MakeSiteRequestSchema = z.strictObject({
  registryId: SharedRegistryIdSchema,
  namespace: SiteNamespaceSchema,
});
export type MakeSiteRequest = z.infer<typeof MakeSiteRequestSchema>;

/** One file as it will be written: its path and every byte of it, as text. */
export const SiteFileSchema = z.strictObject({
  path: z.string().min(1).max(64),
  text: z.string().max(8 * 1024 * 1024),
});
export type SiteFile = z.infer<typeof SiteFileSchema>;

/** An item this site could not carry in the standard format, by name, with the reason. */
export const SiteLeftOutSchema = z.strictObject({
  name: z.string().min(1).max(200),
  kind: z.string().min(1).max(32),
  reason: z
    .string()
    .min(1)
    .max(280)
    .refine(text => !HIDDEN_IN_LINE.test(text)),
});
export type SiteLeftOut = z.infer<typeof SiteLeftOutSchema>;

/**
 * `POST /v1/registry-site/preview`: every file, in full, exactly as it will be written (the ledger last), and what was
 * left out. The caller writes THESE bytes: nothing is built again between the review and the write.
 */
export const MakeSitePreviewSchema = z.strictObject({
  registryId: SharedRegistryIdSchema,
  namespace: z.string(),
  files: z.array(SiteFileSchema).min(1).max(8),
  leftOut: z.array(SiteLeftOutSchema).max(4_096),
  /** MCP items the site lists. */
  servers: z.number().int().nonnegative(),
  /** Skills (and other kinds) in the registry: the standard format has no place for them; the signed file carries them. */
  carriedOnlyBySignedFile: z.number().int().nonnegative(),
});
export type MakeSitePreview = z.infer<typeof MakeSitePreviewSchema>;

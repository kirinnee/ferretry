/**
 * THE SITES THIS MACHINE READS. Adding one reads its first page once, so an address that is not a marketplace is refused
 * with a sentence before anything is kept; the site is then one more public list in Find, named by its host, never signed,
 * and removable. The kept document is names and addresses only.
 */
import type { PublicWebPort } from '@ferretry/kernel/contract';
import { z } from 'zod';
import {
  REGISTRY_SITES_MAX,
  HIDDEN_IN_LINE,
  RegistrySiteSchema,
  SITE_OFFERS_SHOWN,
  type SiteOffers,
  type RegistrySite,
  type RegistrySitesAnswer,
  type SiteListId,
} from '../../../contract/index.ts';
import { siteAddress, type SiteAddress } from './address.ts';
import { SiteList } from './list.ts';
import { readSitePage } from './reader.ts';

const StoredSite = z.strictObject({ id: RegistrySiteSchema.shape.id, address: z.string().min(1).max(2048) });
export const RegistrySitesDocumentSchema = z.strictObject({
  version: z.literal(1),
  sites: z.array(StoredSite).max(REGISTRY_SITES_MAX),
});
export type RegistrySitesDocument = z.infer<typeof RegistrySitesDocumentSchema>;
export const EMPTY_SITES_DOCUMENT: RegistrySitesDocument = { version: 1, sites: [] };

export type SiteRefusalCode = 'sites_full' | 'site_known' | 'site_unknown';
export class SiteRefusal extends Error {
  constructor(
    readonly code: SiteRefusalCode,
    message: string,
  ) {
    super(message);
  }
}

export interface SiteStore {
  read(): Promise<RegistrySitesDocument>;
  write(value: RegistrySitesDocument): Promise<void>;
}

export class RegistrySiteService {
  readonly #lists = new Map<string, SiteList>();
  readonly #ready: Promise<void>;

  constructor(
    private readonly deps: {
      readonly web: PublicWebPort;
      readonly store: SiteStore;
      readonly now: () => number;
      /** The set of sites changed: Find reads the new set. */
      readonly changed: () => void;
    },
  ) {
    this.#ready = this.#load();
  }

  async #load(): Promise<void> {
    try {
      const document = await this.deps.store.read();
      for (const stored of document.sites) {
        const address = await siteAddress(stored.address).catch(() => undefined);
        // An address that no longer reads as a site, or whose id moved, is dropped: it is never read under another name.
        if (address !== undefined && address.id === stored.id)
          this.#lists.set(address.id, new SiteList(address, this.deps.web, this.deps.now));
      }
    } catch {
      // A damaged file reads as no sites; the next add writes a new one and says nothing was lost silently.
    }
    if (this.#lists.size > 0) this.deps.changed();
  }

  /** The lists Find reads right now (empty until the document is read). */
  lists(): readonly SiteList[] {
    return [...this.#lists.values()];
  }

  /** The address of one site, for a download. */
  site(id: string): SiteAddress | undefined {
    return this.#lists.get(id)?.address;
  }

  async list(): Promise<RegistrySitesAnswer> {
    await this.#ready;
    return { sites: this.lists().map(list => list.status()) };
  }

  /** What this address offers, from its first page. Nothing is kept: a person decides after reading it. */
  async offers(pasted: string): Promise<SiteOffers> {
    await this.#ready;
    const address = await siteAddress(pasted);
    const page = await readSitePage(this.deps.web, address, undefined);
    const usable = page.entries.filter(entry => !HIDDEN_IN_LINE.test(entry.name));
    return {
      id: address.id,
      name: address.name,
      address: address.listUrl,
      added: this.#lists.has(address.id),
      offers: usable.slice(0, SITE_OFFERS_SHOWN).map(entry => ({
        name: entry.name,
        kind: 'mcp' as const,
        ...(entry.version === undefined ? {} : { version: entry.version }),
      })),
      total: usable.length,
      more: page.next !== undefined,
    };
  }

  async add(pasted: string): Promise<RegistrySite> {
    await this.#ready;
    // An address or a read that is refused throws its own sentence (SiteAddressRefused, SiteReadFailed); the route words it.
    const address = await siteAddress(pasted);
    if (this.#lists.has(address.id)) throw new SiteRefusal('site_known', 'This site is already added.');
    if (this.#lists.size >= REGISTRY_SITES_MAX)
      throw new SiteRefusal('sites_full', `At most ${String(REGISTRY_SITES_MAX)} sites are read. Remove one first.`);
    await readSitePage(this.deps.web, address, undefined);
    await this.deps.store.write({
      version: 1,
      sites: [
        ...this.lists().map(list => ({ id: list.address.id, address: list.address.source })),
        { id: address.id, address: address.source },
      ],
    });
    const list = new SiteList(address, this.deps.web, this.deps.now);
    this.#lists.set(address.id, list);
    this.deps.changed();
    return list.status();
  }

  async remove(id: SiteListId): Promise<void> {
    await this.#ready;
    if (!this.#lists.has(id)) throw new SiteRefusal('site_unknown', 'This site is not added.');
    await this.deps.store.write({
      version: 1,
      sites: this.lists()
        .filter(list => list.address.id !== id)
        .map(list => ({ id: list.address.id, address: list.address.source })),
    });
    this.#lists.delete(id);
    this.deps.changed();
  }
}

/**
 * ONE MARKETPLACE SITE AS ONE FIND LIST. Find calls `page()` from a background read, never from a search. Each call reads
 * ONE page of the site (the first has no cursor); the cursor handed back says how many pages and rows were read so far,
 * so a site that never ends is read only as far as the limits allow, and says so.
 *
 * A list that fails throws: Find keeps its last rows and shows how old they are. The status kept here is what the person
 * is told beside the site: reading, on (with when) or failed (with why).
 */
import type { PublicWebPort } from '@ferretry/kernel/contract';
import {
  REGISTRY_SITE_MAX_PAGES,
  REGISTRY_SITE_MAX_ROWS,
  type RegistryFindSource,
  type RegistryFindSourcePage,
  type RegistrySite,
} from '../../../contract/index.ts';
import type { SiteAddress } from './address.ts';
import { readSitePage, SiteReadFailed } from './reader.ts';

interface Progress {
  readonly pages: number;
  readonly rows: number;
  readonly cursor?: string;
}

const encode = (progress: Progress): string =>
  `${String(progress.pages)}:${String(progress.rows)}:${encodeURIComponent(progress.cursor ?? '')}`;
function decode(cursor: string): Progress {
  const [pages = '', rows = '', rest = ''] = cursor.split(':');
  const [p, r] = [Number(pages), Number(rows)];
  if (!Number.isInteger(p) || !Number.isInteger(r) || p < 0 || r < 0)
    throw new SiteReadFailed('The list was asked from a place it never gave.');
  return { pages: p, rows: r, ...(rest === '' ? {} : { cursor: decodeURIComponent(rest) }) };
}

export class SiteList implements RegistryFindSource {
  readonly type = 'public' as const;
  readonly name: string;
  #state: RegistrySite['state'] = 'reading';
  #rows = 0;
  #readAt: string | undefined;
  #note: string | undefined;

  constructor(
    readonly address: SiteAddress,
    private readonly web: PublicWebPort,
    private readonly now: () => number,
  ) {
    this.name = address.name;
  }

  async page(cursor: string | undefined, signal: AbortSignal): Promise<RegistryFindSourcePage> {
    const before = cursor === undefined ? { pages: 0, rows: 0 } : decode(cursor);
    try {
      if (signal.aborted) throw new SiteReadFailed('The read was stopped.');
      const page = await readSitePage(this.web, this.address, before.cursor);
      const rows = before.rows + page.entries.length;
      const pages = before.pages + 1;
      this.#rows = rows;
      const limited = page.next !== undefined && (pages >= REGISTRY_SITE_MAX_PAGES || rows >= REGISTRY_SITE_MAX_ROWS);
      if (page.next === undefined || limited) {
        this.#state = 'on';
        this.#readAt = new Date(this.now()).toISOString();
        this.#note = limited ? 'This site lists more than is read here; the first part is shown.' : undefined;
        return { entries: page.entries };
      }
      return { entries: page.entries, next: encode({ pages, rows, cursor: page.next }) };
    } catch (error) {
      this.#state = 'failed';
      this.#note = error instanceof SiteReadFailed ? error.message : 'This site could not be read.';
      throw error;
    }
  }

  /** Where the site stands, as the person is told. */
  status(): RegistrySite {
    return {
      id: this.address.id,
      name: this.address.name,
      address: this.address.listUrl,
      state: this.#state,
      rows: this.#rows,
      ...(this.#readAt === undefined ? {} : { readAt: this.#readAt }),
      ...(this.#note === undefined ? {} : { note: this.#note }),
    };
  }
}

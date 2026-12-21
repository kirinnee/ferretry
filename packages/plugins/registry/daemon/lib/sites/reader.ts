/**
 * READING A MARKETPLACE SITE, only ever through the guarded public reader: https on the standard port, no private
 * address, the site's own host for the first request AND every redirect, a size and a time cap on every page, and a bound on
 * pages and rows. What a site says is outside text: it is read through a schema, cut to Find's bounds, and judged only by
 * parsing, never by the content type it claims (a static host serves a file with no ending as plain bytes).
 *
 * - A `nextCursor` is a VALUE, never an address: it is asked for as `?cursor=<value>` at the same list file.
 */
import type { PublicWebPort } from '@ferretry/kernel/contract';
import {
  REGISTRY_FIND_NAME_MAX_LENGTH,
  REGISTRY_FIND_SUMMARY_MAX_LENGTH,
  REGISTRY_FIND_VERSION_MAX_LENGTH,
  ServerJsonSchema,
  serverJsonSetup,
  type RegistryFindEntry,
  type RegistryFindRead,
} from '../../../contract/index.ts';
import {
  REGISTRY_SITE_MAX_PAGES,
  REGISTRY_SITE_MAX_ROWS,
  REGISTRY_SITE_PAGE_BYTES,
  REGISTRY_SITE_PAGE_TIMEOUT_MS,
} from '../../../contract/wire/registry-site.ts';
import { z } from 'zod';
import type { SiteAddress } from './address.ts';

const OFFICIAL = 'io.modelcontextprotocol.registry/official';

/** A read that did not work, in a sentence a person reads beside the site. */
export class SiteReadFailed extends Error {}

const ServerLine = z.object({
  server: z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    version: z.string().optional(),
  }),
  _meta: z
    .object({
      [OFFICIAL]: z
        .object({
          status: z.string().optional(),
          publishedAt: z.iso.datetime({ offset: true }).optional().catch(undefined),
        })
        .optional(),
    })
    .optional(),
});
const PageShape = z.object({
  servers: z.array(z.unknown()),
  metadata: z.object({ nextCursor: z.string().min(1).max(512).optional() }).optional(),
});

export interface SitePage {
  readonly entries: readonly RegistryFindEntry[];
  readonly next?: string;
  /** Lines of the page that were not understood and are left out. */
  readonly skipped: number;
  /** The page's own servers, for a download to look in. */
  readonly servers: readonly unknown[];
}

const cut = (text: string | undefined, max: number): string | undefined => {
  const trimmed = text?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed.slice(0, max);
};

const hex = async (bytes: Uint8Array): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

function pageUrl(site: SiteAddress, cursor: string | undefined): string {
  if (cursor === undefined) return site.listUrl;
  const url = new URL(site.listUrl);
  url.searchParams.set('cursor', cursor);
  return url.href;
}

const sentenceOf = (status: number): string =>
  status === 404 || status === 410
    ? 'There is no v0.1/servers file at this address.'
    : status === 429
      ? 'This site asked to be read less often. It will be tried again later.'
      : 'This site did not answer with its list.';

/** One page of a site. Throws {@link SiteReadFailed}; the words are this machine's own. */
export async function readSitePage(
  web: PublicWebPort,
  site: SiteAddress,
  cursor: string | undefined,
): Promise<SitePage> {
  let answer: Awaited<ReturnType<PublicWebPort['get']>>;
  try {
    answer = await web.get(pageUrl(site, cursor), {
      maxBytes: REGISTRY_SITE_PAGE_BYTES,
      maxHeaderBytes: 16_384,
      timeoutMs: REGISTRY_SITE_PAGE_TIMEOUT_MS,
      allowedHosts: [site.host],
      accept: 'application/json',
    });
  } catch {
    throw new SiteReadFailed(
      'This site could not be reached safely: it must answer over https, from a public address.',
    );
  }
  if (answer.status !== 200) throw new SiteReadFailed(sentenceOf(answer.status));
  let hostOk = false;
  try {
    hostOk = new URL(answer.url).hostname.toLowerCase() === site.host;
  } catch {
    hostOk = false;
  }
  if (!hostOk) throw new SiteReadFailed('This site sent the list from another host, so it was not read.');
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(answer.body));
  } catch {
    throw new SiteReadFailed('This address does not answer with the MCP registry list.');
  }
  const page = PageShape.safeParse(body);
  if (!page.success || page.data.servers.length > REGISTRY_SITE_MAX_ROWS)
    throw new SiteReadFailed('This address does not answer with the MCP registry list.');
  const entries: RegistryFindEntry[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const raw of page.data.servers) {
    const line = ServerLine.safeParse(raw);
    const name = line.success ? line.data.server.name.trim() : '';
    if (!line.success || name === '' || name.length > REGISTRY_FIND_NAME_MAX_LENGTH || seen.has(name)) {
      skipped += 1;
      continue;
    }
    const status = line.data._meta?.[OFFICIAL]?.status;
    if (status !== undefined && status !== 'active') continue;
    seen.add(name);
    const description = cut(line.data.server.description, REGISTRY_FIND_SUMMARY_MAX_LENGTH);
    const version = cut(line.data.server.version, REGISTRY_FIND_VERSION_MAX_LENGTH);
    entries.push({
      key: name,
      kind: 'mcp',
      name,
      ...(description === undefined ? {} : { summary: description }),
      ...(version === undefined ? {} : { version }),
    });
  }
  const next = page.data.metadata?.nextCursor;
  return {
    entries,
    ...(next === undefined ? {} : { next }),
    skipped,
    servers: page.data.servers,
  };
}

/**
 * The exact version a person opened, read again from the site: its pages are followed (at most {@link REGISTRY_SITE_MAX_PAGES})
 * until the name and version are found, and read as one exact setup by the same interpreter the official list uses.
 */
export async function readSiteEntry(
  web: PublicWebPort,
  site: SiteAddress,
  key: string,
  version: string,
): Promise<RegistryFindRead> {
  let cursor: string | undefined;
  for (let pages = 0; pages < REGISTRY_SITE_MAX_PAGES; pages += 1) {
    const page = await readSitePage(web, site, cursor);
    for (const raw of page.servers) {
      const line = ServerLine.safeParse(raw);
      if (!line.success || line.data.server.name !== key || line.data.server.version !== version) continue;
      const status = line.data._meta?.[OFFICIAL]?.status;
      if (status !== undefined && status !== 'active')
        return { kind: 'gone', sentence: 'This version is no longer active, so it cannot be installed.' };
      const server = ServerJsonSchema.safeParse((raw as { server: unknown }).server);
      if (!server.success)
        return { kind: 'cannot-express', sentence: 'This entry cannot be read as one ordinary MCP setup.' };
      const read = serverJsonSetup(server.data);
      if (read.kind !== 'setup') return { kind: 'cannot-express', sentence: read.sentence };
      const suffix = (await hex(new TextEncoder().encode(key))).slice(0, 16);
      const base = `mcp-${(key.split('/')[1] ?? 'server').replace(/[^A-Za-z0-9_-]/gu, '-').slice(0, 35)}`;
      return {
        kind: 'setup',
        name: key,
        version,
        itemName: `${base}-${suffix}`,
        setup: read.setup,
        source: { url: site.listUrl, namespace: key, revision: version },
        ...(line.data._meta?.[OFFICIAL]?.publishedAt === undefined
          ? {}
          : { publishedAt: line.data._meta[OFFICIAL].publishedAt }),
        review: read.review,
      };
    }
    if (page.next === undefined) break;
    cursor = page.next;
  }
  return {
    kind: 'changed',
    sentence: 'This site no longer lists that name and version; open it again to review what it lists now.',
  };
}

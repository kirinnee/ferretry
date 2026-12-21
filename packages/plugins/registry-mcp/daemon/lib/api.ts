/**
 * What the official MCP Registry's `GET /v0.1/servers` answers, and the address of one page of it. Everything it says is
 * outside text: it is read through this schema, cut to Find's bounds, and nothing else of it is kept.
 */
import {
  REGISTRY_FIND_NAME_MAX_LENGTH,
  REGISTRY_FIND_SUMMARY_MAX_LENGTH,
  REGISTRY_FIND_VERSION_MAX_LENGTH,
} from '@ferretry/plugin-registry/contract';
import { z } from 'zod';
import { MCP_REGISTRY_PAGE_SIZE, MCP_REGISTRY_URL, type McpRegistryCachedRow } from '../../contract/index.ts';

const OFFICIAL = 'io.modelcontextprotocol.registry/official';

const ServerSchema = z.object({
  server: z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    version: z.string().optional(),
  }),
  _meta: z.object({ [OFFICIAL]: z.object({ status: z.string().optional() }).optional() }).optional(),
});

const PageSchema = z.object({
  servers: z.array(z.unknown()),
  metadata: z.object({ nextCursor: z.string().min(1).max(512).optional() }).optional(),
});

/** One server of a page: kept (`row`) or gone (`name`: deleted or deprecated, so it leaves the list). */
type McpRegistryChange =
  | { readonly kind: 'row'; readonly row: McpRegistryCachedRow }
  | { readonly kind: 'gone'; readonly name: string };

export interface McpRegistryPage {
  readonly changes: readonly McpRegistryChange[];
  readonly next?: string;
  /** Servers of the page that were not understood and are left out. */
  readonly skipped: number;
}

const cut = (text: string | undefined, max: number): string | undefined => {
  const trimmed = text?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed.slice(0, max);
};

/** One page of the answer; `undefined` when it is not the registry's shape at all. */
export function readMcpRegistryPage(body: unknown): McpRegistryPage | undefined {
  const page = PageSchema.safeParse(body);
  if (!page.success) return undefined;
  // More than the 100 a page may hold is not the registry's page: refused before one entry is looked at.
  if (page.data.servers.length > MCP_REGISTRY_PAGE_SIZE) return undefined;
  const changes: McpRegistryChange[] = [];
  let skipped = 0;
  for (const raw of page.data.servers) {
    const parsed = ServerSchema.safeParse(raw);
    const name = parsed.success ? parsed.data.server.name.trim() : '';
    // A name past Find's bound is left out, never cut: a cut name would be another server's.
    if (!parsed.success || name === '' || name.length > REGISTRY_FIND_NAME_MAX_LENGTH) {
      skipped += 1;
      continue;
    }
    // A server that is not `active` (deleted or deprecated) is not offered: an incremental read hears of it going.
    const status = parsed.data._meta?.[OFFICIAL]?.status;
    if (status !== undefined && status !== 'active') {
      changes.push({ kind: 'gone', name });
      continue;
    }
    const description = cut(parsed.data.server.description, REGISTRY_FIND_SUMMARY_MAX_LENGTH);
    const version = cut(parsed.data.server.version, REGISTRY_FIND_VERSION_MAX_LENGTH);
    changes.push({ kind: 'row', row: [name, description ?? '', version ?? ''] });
  }
  const next = page.data.metadata?.nextCursor;
  return { changes, ...(next === undefined ? {} : { next }), skipped };
}

/** The address of one page: the newest version of each server only, 100 at a time, and only what changed since `since`. */
export function mcpRegistryPageUrl(options: {
  readonly cursor?: string;
  readonly since?: string;
  /** A smaller page than the 100 a read asks for: the will-install look takes only a few. */
  readonly limit?: number;
}): string {
  const url = new URL(MCP_REGISTRY_URL);
  url.searchParams.set('version', 'latest');
  url.searchParams.set('limit', String(options.limit ?? MCP_REGISTRY_PAGE_SIZE));
  if (options.since !== undefined) url.searchParams.set('updated_since', options.since);
  if (options.cursor !== undefined) url.searchParams.set('cursor', options.cursor);
  return url.toString();
}

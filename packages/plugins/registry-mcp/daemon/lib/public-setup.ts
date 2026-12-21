/** Pure exact-version reader for Registry's guarded public door; the background list fetch is independent. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ServerJsonSchema,
  serverJsonSetup,
  type RegistryFindRead,
  type RegistryFindReader,
} from '@ferretry/plugin-registry/contract';
import { MCP_REGISTRY_URL } from '../../contract/index.ts';

const Entry = z.object({
  server: ServerJsonSchema,
  _meta: z.object({
    'io.modelcontextprotocol.registry/official': z.object({
      status: z.string().max(4096),
      publishedAt: z.iso.datetime({ offset: true }).optional().catch(undefined),
    }),
  }),
});

const no = (sentence: string): RegistryFindRead => ({ kind: 'cannot-express', sentence });

const ADDRESS_SENTENCE = 'Choose a named server at an exact version before opening its review.';

export function mcpRegistryVersionAddress(key: string, version: string): string {
  if (
    !/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/u.test(key) ||
    key.length > 200 ||
    version.length > 64 ||
    !/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/u.test(version) ||
    /^(?:latest|next|nightly)$/iu.test(version)
  )
    throw new Error(ADDRESS_SENTENCE);
  return `${MCP_REGISTRY_URL}/${encodeURIComponent(key)}/versions/${encodeURIComponent(version)}`;
}

export function parseMcpRegistrySetup(bytes: Uint8Array): RegistryFindRead {
  try {
    if (bytes.byteLength > 2 * 1024 * 1024) return no('This entry is larger than a public setup may be.');
    const parsed = Entry.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    if (!parsed.success) return no('This entry cannot be read as one ordinary MCP setup.');
    const { server, _meta: meta } = parsed.data;
    const published = meta['io.modelcontextprotocol.registry/official'].publishedAt;
    if (meta['io.modelcontextprotocol.registry/official'].status !== 'active')
      return { kind: 'gone', sentence: 'This version is no longer active, so it cannot be installed.' };
    let url: string;
    try {
      url = mcpRegistryVersionAddress(server.name, server.version);
    } catch {
      return no(ADDRESS_SENTENCE);
    }
    const read = serverJsonSetup(server);
    if (read.kind !== 'setup') return no(read.sentence);
    const suffix = createHash('sha256').update(server.name).digest('hex').slice(0, 16);
    const base = `mcp-${(server.name.split('/')[1] ?? 'server').replace(/[^A-Za-z0-9_-]/gu, '-').slice(0, 35)}`;
    return {
      kind: 'setup',
      name: server.name,
      version: server.version,
      itemName: `${base}-${suffix}`,
      setup: read.setup,
      source: { url, namespace: server.name, revision: server.version },
      ...(published === undefined ? {} : { publishedAt: published }),
      review: read.review,
    };
  } catch {
    return no('This entry cannot be read as one ordinary MCP setup.');
  }
}

export const mcpRegistryReader: RegistryFindReader = {
  address: mcpRegistryVersionAddress,
  parse: parseMcpRegistrySetup,
};

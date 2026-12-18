import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import { EMPTY_MCP_CATALOG_STATE, MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../contract/index.ts';
import { StateMcpCatalogStore } from '../../daemon/adapters/catalog-store.ts';

/** `state/mcp/catalog.json` through the kernel's state port: a machine that never decided anything is empty; a damaged one raises. */

const state = (held: unknown, written: unknown[] = []): StatePort =>
  ({
    read: async () => held,
    write: async (file: unknown, value: unknown) => void written.push([file, value]),
  }) as unknown as StatePort;

describe('the catalog store', () => {
  test('reads nothing as the empty document, and what is there as it is', async () => {
    expect(await new StateMcpCatalogStore(state(ok(undefined))).read()).toEqual(EMPTY_MCP_CATALOG_STATE);

    const decided: McpCatalogStateFile = { ...EMPTY_MCP_CATALOG_STATE, trust: { '/a\nb': 'a'.repeat(64) } };
    expect(await new StateMcpCatalogStore(state(ok(decided))).read()).toEqual(decided);
  });

  test('a document that will not read raises: it is not taken for "nothing approved, nothing switched off"', async () => {
    await expect(new StateMcpCatalogStore(state(err('damaged'))).read()).rejects.toThrow('not a document');
  });

  test('writes the whole document under its own definition', async () => {
    const written: unknown[] = [];
    await new StateMcpCatalogStore(state(ok(undefined), written)).write(EMPTY_MCP_CATALOG_STATE);

    expect(written).toEqual([[MCP_CATALOG_STATE, EMPTY_MCP_CATALOG_STATE]]);
  });
});

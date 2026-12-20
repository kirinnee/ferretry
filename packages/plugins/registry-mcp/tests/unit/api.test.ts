import { describe, expect, test } from 'bun:test';
import { MCP_REGISTRY_HOST } from '../../contract/index.ts';
import { mcpRegistryPageUrl, readMcpRegistryPage } from '../../daemon/lib/api.ts';
import { fixture, server } from './support.ts';

describe('one page of the official MCP Registry', () => {
  test('a real answer gives one row per server and the cursor of the next page', () => {
    // Act
    const page = readMcpRegistryPage(fixture('list-page.json'));

    // Assert
    expect(page?.next).toBe('ac.snag/snag:1.0.0');
    expect(page?.skipped).toBe(0);
    expect(page?.changes).toHaveLength(5);
    expect(page?.changes[0]).toEqual({
      kind: 'row',
      row: ['ac.colleague/meeting-polls', expect.stringContaining('meeting polls'), '0.2.0'],
    });
  });

  test('a server that is deleted or deprecated is told as gone, an active one as a row', () => {
    // Act
    const page = readMcpRegistryPage(fixture('changes-page.json'));

    // Assert
    expect(page?.changes.map(change => change.kind)).toEqual(['gone', 'gone', 'row']);
    expect(page?.next).toBeUndefined();
  });

  test('a server without a description or a version is a row with those left empty', () => {
    // Act
    const page = readMcpRegistryPage({ servers: [{ server: { name: 'a/b' } }] });

    // Assert
    expect(page?.changes).toEqual([{ kind: 'row', row: ['a/b', '', ''] }]);
  });

  test('text is cut to the bounds Find keeps', () => {
    // Act
    const page = readMcpRegistryPage({ servers: [server('a/b', 'v'.repeat(100), 'active', ` ${'d'.repeat(400)} `)] });

    // Assert
    const row = page?.changes[0];
    expect(row?.kind === 'row' && [row.row[1].length, row.row[2].length]).toEqual([280, 64]);
  });

  test('a server that is not understood, or whose name is too long to keep whole, is left out and counted', () => {
    // Act
    const page = readMcpRegistryPage({
      servers: [
        null,
        { server: { name: '   ' } },
        { server: { name: 'n'.repeat(201) } },
        { nothing: true },
        server('ok/one'),
      ],
    });

    // Assert
    expect([page?.skipped, page?.changes.length]).toEqual([4, 1]);
  });

  test('something that is not the registry list is refused whole', () => {
    expect(readMcpRegistryPage({ servers: 'many' })).toBeUndefined();
    expect(readMcpRegistryPage(null)).toBeUndefined();
    expect(readMcpRegistryPage({ servers: [], metadata: { nextCursor: '' } })).toBeUndefined();
  });

  test('the address is the registry host, newest versions, 100 a page, with the cursor and the since only when given', () => {
    // Act
    const first = new URL(mcpRegistryPageUrl({}));
    const later = new URL(mcpRegistryPageUrl({ cursor: 'a/b:1', since: '2026-12-20T00:00:00Z' }));

    // Assert
    expect([first.protocol, first.host, first.pathname]).toEqual(['https:', MCP_REGISTRY_HOST, '/v0.1/servers']);
    expect(Object.fromEntries(first.searchParams)).toEqual({ version: 'latest', limit: '100' });
    expect(Object.fromEntries(later.searchParams)).toEqual({
      version: 'latest',
      limit: '100',
      updated_since: '2026-12-20T00:00:00Z',
      cursor: 'a/b:1',
    });
  });
});

describe('a page larger than the registry gives', () => {
  test('more than a hundred servers is refused before any entry is looked at', () => {
    const many = Array.from({ length: 101 }, (_, at) => server(`x/${String(at)}`));
    expect(readMcpRegistryPage({ servers: many, metadata: { count: 101 } })).toBeUndefined();
    expect(readMcpRegistryPage({ servers: many.slice(0, 100), metadata: { count: 100 } })?.changes).toHaveLength(100);
  });
});

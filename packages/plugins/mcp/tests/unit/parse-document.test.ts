import { describe, expect, test } from 'bun:test';
import { parseHarnessDocument } from '../../daemon/lib/inventory/parse-document.ts';

describe('parsing a harness document', () => {
  test('JSON text is parsed as JSON', () => {
    expect(parseHarnessDocument('{"mcpServers":{"docs":{"url":"https://docs.example.com/mcp"}}}', 'json')).toEqual({
      mcpServers: { docs: { url: 'https://docs.example.com/mcp' } },
    });
  });

  test('TOML text is parsed as TOML: Codex’s [mcp_servers.<name>] tables, arrays and nested tables', () => {
    const text = [
      'model = "gpt"',
      '[mcp_servers.docs]',
      'url = "https://docs.example.com/mcp"',
      '[mcp_servers.tool]',
      'command = "npx"',
      'args = ["tool", "-y"]',
      '[mcp_servers.tool.env]',
      'KEY = "value"',
    ].join('\n');
    expect(parseHarnessDocument(text, 'toml')).toEqual({
      model: 'gpt',
      mcp_servers: {
        docs: { url: 'https://docs.example.com/mcp' },
        tool: { command: 'npx', args: ['tool', '-y'], env: { KEY: 'value' } },
      },
    });
  });

  test('text that is not in the format throws, for the reader to say so without quoting it', () => {
    expect(() => parseHarnessDocument('{ not json', 'json')).toThrow();
    expect(() => parseHarnessDocument('[mcp_servers', 'toml')).toThrow();
  });
});

describe('a document the parser reads as empty without reading it', () => {
  test('a TOML text with content that parses to nothing (a leftover byte-order mark) is unreadable, not an empty file', () => {
    expect(() => parseHarnessDocument('﻿', 'toml')).toThrow();
  });

  test('a blank or comments-only TOML text is an empty document', () => {
    expect(parseHarnessDocument('', 'toml')).toEqual({});
    expect(parseHarnessDocument('  \r\n\t\n# only a comment\n   # another\n', 'toml')).toEqual({});
  });
});

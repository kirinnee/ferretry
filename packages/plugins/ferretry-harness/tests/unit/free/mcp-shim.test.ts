import { describe, expect, test } from 'bun:test';
import {
  formatToolList,
  formatToolSchema,
  parseCallArguments,
  parseShimRequest,
  shimScript,
} from '../../../agent/modes/free/lib/mcp-shim.ts';

describe('what the shell shim asked for', () => {
  test('server only: list; server and tool: describe; with arguments: call', () => {
    expect(parseShimRequest({ server: 'files', tool: null, args: null })).toEqual({ kind: 'list', server: 'files' });
    expect(parseShimRequest({ server: 'files', tool: 'read', args: null })).toEqual({
      kind: 'describe',
      server: 'files',
      tool: 'read',
    });
    expect(parseShimRequest({ server: 'files', tool: 'read', args: '{"p":1}' })).toEqual({
      kind: 'call',
      server: 'files',
      tool: 'read',
      args: '{"p":1}',
    });
  });

  test('no server is an error', () => {
    expect(parseShimRequest({ server: null, tool: null, args: null })).toEqual({ error: 'fy-mcp: no server named' });
    expect(parseShimRequest({ server: ' ', tool: null, args: null })).toEqual({ error: 'fy-mcp: no server named' });
  });

  test('call arguments are a JSON object, or empty for none', () => {
    expect(parseCallArguments('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseCallArguments('  ')).toEqual({ ok: true, value: {} });
    expect(parseCallArguments('[1]')).toEqual({ ok: false, message: 'fy-mcp: the arguments must be a JSON object' });
    expect(parseCallArguments('{bad')).toMatchObject({ ok: false });
  });
});

describe('what it prints', () => {
  const tools = [
    {
      name: 'read',
      description: '\nRead a file.\nMore.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    },
    { name: 'ping' },
  ];

  test('a list: one line per tool, the first line of its description', () => {
    expect(formatToolList('files', tools)).toBe('read — Read a file.\nping');
    expect(formatToolList('files', [])).toBe('files: no tools');
  });

  test('a tool: its description and its input schema', () => {
    const text = formatToolSchema(tools[0] as never);
    expect(text).toStartWith('read\n\nRead a file.\nMore.\ninput schema:\n{');
    expect(text).toContain('"path"');
    expect(formatToolSchema({ name: 'ping' })).toBe('ping\ninput schema:\n{\n  "type": "object"\n}');
  });
});

describe('the script', () => {
  test('is POSIX sh with the mailbox baked in and quoted', () => {
    const script = shimScript("/h/it's/mcp");
    expect(script).toStartWith('#!/bin/sh\n');
    expect(script).toContain("MAILBOX='/h/it'\\''s/mcp'");
    expect(script).toMatch(/exit "\$\{code:-1\}"/);
    expect(script).not.toContain('[[');
  });
});

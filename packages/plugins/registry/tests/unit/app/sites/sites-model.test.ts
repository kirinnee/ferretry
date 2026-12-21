import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import {
  namespaceProblem,
  offersHeading,
  offersNotShown,
  reviewFiles,
  siteCommand,
  siteFailure,
} from '../../../../app/features/sites/sites-model.ts';
import { offersOf } from './support.ts';

describe('the will-install list words', () => {
  it('counts the servers, and says when it is only a first page', () => {
    expect(offersHeading(offersOf({ total: 0, offers: [] }))).toBe('It lists no servers.');
    expect(offersHeading(offersOf({ total: 1 }))).toBe('It offers 1 MCP server.');
    expect(offersHeading(offersOf({ total: 7 }))).toBe('It offers 7 MCP servers.');
    expect(offersHeading(offersOf({ total: 7, more: true }))).toBe(
      'It offers at least 7 MCP servers, on its first page.',
    );
  });
  it('counts what is not drawn, never below zero', () => {
    expect(offersNotShown(offersOf({ total: 9 }))).toBe(7);
    expect(offersNotShown(offersOf({ total: 2 }))).toBe(0);
    expect(offersNotShown(offersOf({ total: 0 }))).toBe(0);
  });
});

describe('marketplace choices and words', () => {
  it('uses the contract namespace check, including the official namespace refusal', () => {
    expect(namespaceProblem(' io.github.kirin ')).toBeNull();
    expect(namespaceProblem('io.modelcontextprotocol.tools')).toBe(
      'io.modelcontextprotocol is the official registry’s',
    );
    expect(namespaceProblem('IO.ModelContextProtocol')).toBe('io.modelcontextprotocol is the official registry’s');
    expect(namespaceProblem('')).toContain('reverse-DNS');
    expect(namespaceProblem('hello world')).toContain('reverse-DNS');
  });
  it('quotes registry names safely and leaves an obvious folder placeholder', () => {
    expect(siteCommand("Kirin's tools; echo nope", ' io.github.kirin ')).toBe(
      "fy registry site 'Kirin'\\''s tools; echo nope' --namespace 'io.github.kirin' --out <folder>",
    );
    expect(() => siteCommand('Tools', 'io.modelcontextprotocol.bad')).toThrow();
  });
  it('moves only the ledger, preserving every byte of each file', () => {
    const ledger = { path: '.ferretry-site.json', text: 'ledger\n' };
    const a = { path: 'README.md', text: 'A\n' };
    const b = { path: 'v0.1/servers', text: 'B\n' };
    expect(reviewFiles([ledger, a, b])).toEqual([a, b, ledger]);
    expect(reviewFiles([a])).toEqual([a]);
  });
  it('shows daemon sentences as given and keeps transport errors out of the screen', () => {
    expect(siteFailure(new DaemonCallError(422, 'site_refused', 'Use a public HTTPS address.'))).toBe(
      'Use a public HTTPS address.',
    );
    expect(siteFailure(new Error('private fixture'))).toContain('Reconnect');
    expect(siteFailure(undefined)).not.toContain('undefined');
  });
});

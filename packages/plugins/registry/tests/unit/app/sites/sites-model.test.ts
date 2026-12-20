import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { namespaceProblem, reviewFiles, siteCommand, siteFailure } from '../../../../app/features/sites/sites-model.ts';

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

import { describe, expect, test } from 'bun:test';
import {
  AddRegistrySiteRequestSchema,
  MakeSiteRequestSchema,
  SiteListIdSchema,
  SiteNamespaceSchema,
} from '../../../contract/wire/registry-site.ts';

const registryId = `cat_${'A'.repeat(22)}`;

describe('marketplace site wire', () => {
  test('a namespace is reverse-DNS and never the official registry’s', () => {
    for (const ok of ['io.github.kirin', 'com.example', 'x', ' io.github.kirin '])
      expect(SiteNamespaceSchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      '',
      '-x',
      'x-',
      'a b',
      'a/b',
      'io.modelcontextprotocol',
      'IO.ModelContextProtocol.servers',
      'io.modelcontextprotocol.x',
    ])
      expect(SiteNamespaceSchema.safeParse(bad).success).toBe(false);
    expect(SiteNamespaceSchema.parse(' io.github.kirin ')).toBe('io.github.kirin');
    expect(SiteNamespaceSchema.safeParse('io.modelcontextprotocolx').success).toBe(true);
  });
  test('a list id is site: and twelve hex digits', () => {
    expect(SiteListIdSchema.safeParse('site:0123456789ab').success).toBe(true);
    for (const bad of ['site:xyz', 'mcp-registry', 'site:0123456789abc'])
      expect(SiteListIdSchema.safeParse(bad).success).toBe(false);
  });
  test('requests are strict', () => {
    expect(AddRegistrySiteRequestSchema.safeParse({ address: ' https://x.example ' }).data).toEqual({
      address: 'https://x.example',
    });
    expect(AddRegistrySiteRequestSchema.safeParse({ address: '' }).success).toBe(false);
    expect(AddRegistrySiteRequestSchema.safeParse({ address: 'x', extra: 1 }).success).toBe(false);
    expect(MakeSiteRequestSchema.safeParse({ registryId, namespace: 'io.github.kirin' }).success).toBe(true);
    expect(MakeSiteRequestSchema.safeParse({ registryId: 'nope', namespace: 'io.github.kirin' }).success).toBe(false);
  });
});

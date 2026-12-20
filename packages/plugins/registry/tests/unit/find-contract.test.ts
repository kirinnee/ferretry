import { describe, expect, test } from 'bun:test';
import {
  REGISTRY_FIND_DEFAULT_LIMIT,
  RegistryFindAnswerSchema,
  RegistryFindOpenedSchema,
  RegistryFindQuerySchema,
  type RegistryFindAnswer,
} from '../../contract/index.ts';

const answer: RegistryFindAnswer = {
  items: [
    {
      id: `fit_${'A'.repeat(22)}`,
      kind: 'mcp',
      name: 'com.example/pdf',
      list: { id: 'mcp-registry', name: 'MCP Registry', type: 'public' },
      signed: false,
      installed: false,
      update: false,
      screens: false,
    },
  ],
  lists: [{ id: 'mcp-registry', name: 'MCP Registry', type: 'public', state: 'late', readAt: '2026-12-19T20:00:00Z' }],
  indexing: false,
};

describe('the Find answer', () => {
  test('takes a page whose rows say kind, name, list, signed and installed', () => {
    expect(RegistryFindAnswerSchema.parse(answer)).toEqual(answer);
  });

  test('refuses outside text that hides or breaks a line', () => {
    const [item] = answer.items;
    for (const name of ['pdf\u202Egpj', 'two\nlines', ' padded', ''])
      expect(RegistryFindAnswerSchema.safeParse({ ...answer, items: [{ ...item, name }] }).success).toBe(false);
  });
});

describe('where a row opens', () => {
  const [item] = answer.items;
  const shared = {
    sheet: 'shared-item',
    publisher: `fy_daemon_${'D'.repeat(43)}`,
    registryId: `cat_${'B'.repeat(22)}`,
    itemId: `itm_${'C'.repeat(22)}`,
    version: 2,
  };

  test('is one of two sheets, or nothing yet', () => {
    for (const open of [shared, { sheet: 'public-item', list: 'mcp-registry', key: 'com.example/pdf' }, undefined])
      expect(RegistryFindOpenedSchema.safeParse({ item, ...(open === undefined ? {} : { open }) }).success).toBe(true);
  });

  test('takes no address and no third kind of sheet', () => {
    for (const open of [
      { ...shared, url: 'https://example.test' },
      { sheet: 'link', url: 'https://example.test' },
      { sheet: 'public-item', list: 'mcp-registry', key: 'two\nlines' },
    ])
      expect(RegistryFindOpenedSchema.safeParse({ item, open }).success).toBe(false);
  });
});

describe('the Find query', () => {
  test('defaults the page size and reads it from a query string', () => {
    expect(RegistryFindQuerySchema.parse({}).limit).toBe(REGISTRY_FIND_DEFAULT_LIMIT);
    expect(RegistryFindQuerySchema.parse({ q: 'jq', limit: '200', installed: 'true' })).toEqual({
      q: 'jq',
      limit: 200,
      installed: 'true',
    });
  });

  test('refuses a page over the cap and a field it does not have', () => {
    expect(RegistryFindQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
    expect(RegistryFindQuerySchema.safeParse({ sort: 'name' }).success).toBe(false);
  });
});

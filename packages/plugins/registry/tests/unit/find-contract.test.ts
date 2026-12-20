import { describe, expect, test } from 'bun:test';
import {
  REGISTRY_FIND_DEFAULT_LIMIT,
  RegistryFindAnswerSchema,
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

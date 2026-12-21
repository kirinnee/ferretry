import { describe, expect, test } from 'bun:test';
import {
  MCP_REGISTRY_HOST,
  MCP_REGISTRY_LIST_ID,
  MCP_REGISTRY_URL,
  McpRegistryCacheHeadSchema,
  McpRegistryCachePartSchema,
  McpRegistryStatusSchema,
  McpRegistryCachedRowSchema,
} from '../../contract/index.ts';
import { ADD_LIST_STATES } from '@ferretry/plugin-registry/contract';
import manifest from '../../manifest.ts';

describe('the MCP Registry manifest', () => {
  test('takes the Find sources hook under its list id, and reaches one host and no other', () => {
    expect(manifest.hooks.takes.map(take => `${take.hook.name}:${take.key}`)).toEqual([
      `registry.find-sources:${MCP_REGISTRY_LIST_ID}`,
    ]);
    expect(manifest.permissions?.network).toEqual([MCP_REGISTRY_HOST]);
    expect(new URL(MCP_REGISTRY_URL).host).toBe(MCP_REGISTRY_HOST);
    expect(MCP_REGISTRY_URL.startsWith('https://')).toBe(true);
  });

  test('the switch is a person-only route on the same grant as making a registry, and is recorded', () => {
    const put = manifest.actions.routes.find(route => route.key === 'PUT /v1/registry-mcp/added');
    expect(put).toMatchObject({
      caller: 'person',
      capability: { capability: 'sharing', axis: 'use' },
      audit: { record: 'registry.changed' },
    });
    expect(manifest.actions.routes.map(route => route.key)).toEqual([
      'GET /v1/registry-mcp',
      'PUT /v1/registry-mcp/added',
      'POST /v1/registry-mcp/offers',
    ]);
    // reading its servers once reaches an outside host, so it is a person's act and keeps nothing
    expect(manifest.actions.routes.find(route => route.key === 'POST /v1/registry-mcp/offers')).toMatchObject({
      caller: 'person',
      capability: { capability: 'sharing', axis: 'use' },
    });
  });

  test('keeps only a switch and a cache (a head and its parts) under its own state', () => {
    expect(manifest.data.state.map(file => file.path)).toEqual(['switch.json', 'cache-head.json', 'cache/*.json']);
  });
});

describe('the cache file shape', () => {
  test('a row is a name, a description and a version, each within Find’s bounds', () => {
    expect(McpRegistryCachedRowSchema.safeParse(['a/b', '', '']).success).toBe(true);
    expect(McpRegistryCachedRowSchema.safeParse(['a/b', 'x'.repeat(281), '']).success).toBe(false);
    expect(McpRegistryCachePartSchema.safeParse({ rows: [['a', '', '']] }).success).toBe(true);
    expect(
      McpRegistryCachePartSchema.safeParse({ rows: Array.from({ length: 1001 }, () => ['a', '', '']) }).success,
    ).toBe(false);
    expect(
      McpRegistryCacheHeadSchema.safeParse({ since: 'x', fullAt: 1, checkedAt: 1, parts: [{ name: 'p0-5', rows: 1 }] })
        .success,
    ).toBe(true);
    expect(
      McpRegistryCacheHeadSchema.safeParse({ since: 'x', fullAt: 1, checkedAt: 1, parts: [{ name: '../x', rows: 1 }] })
        .success,
    ).toBe(false);
  });
});

describe('the states a row says', () => {
  test('are the four every public list row shares', () => {
    expect(McpRegistryStatusSchema.shape.state.options).toEqual([...ADD_LIST_STATES]);
  });
});

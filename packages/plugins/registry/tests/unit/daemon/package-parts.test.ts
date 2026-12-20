import { describe, expect, test } from 'bun:test';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { SharedRegistryItemSchema } from '../../../contract/wire/shared-registry.ts';
import type { RegistryPartProvider } from '../../../contract/items/parts.ts';
import { registriesFixture } from '../../support/daemon-host.ts';
import { REGISTRY_ID, newIdentity } from '../../support/registry-fixtures.ts';
import { request } from '../registry-installs/service-support.ts';

describe('package parts through the plugin hook and daemon routes', () => {
  test.each([
    { scope: 'project', failSkill: false },
    { scope: 'project', failSkill: true },
    { scope: 'machine', failSkill: false },
    { scope: 'machine', failSkill: true },
  ] as const)('a tool and its skill install together with Skills and MCP off (%s)', async ({ scope, failSkill }) => {
    // Arrange
    const state = new Map<string, unknown>();
    const providers: RegistryPartProvider[] = ['program', 'skill'].map(id => ({
      kind: `test.${id}`,
      prepare: async ({ part }) => {
        const previous = state.get(id);
        return {
          view: {
            destination: id,
            fingerprint: JSON.stringify(previous ?? null),
            review: [],
            warnings: [],
            placeholders: [],
          },
          apply: async () => {
            state.set(id, part.payload);
            if (id === 'skill' && failSkill) throw new Error('skill write failed');
            return part.payload;
          },
          rollback: async () => {
            if (previous === undefined) state.delete(id);
            else state.set(id, previous);
          },
        };
      },
      prepareRemove: async () => {
        const previous = state.get(id);
        return {
          apply: async () => {
            state.delete(id);
          },
          rollback: async () => {
            state.set(id, previous);
          },
        };
      },
    }));
    const projects = fakeProjects();
    expect((await projects.register({ path: '/project', kind: 'existing-folder' })).ok).toBe(true);
    const fx = await registriesFixture({ parts: providers, projects });
    expect((await fx.host.request('GET', '/v1/registry-installs/targets')).json()).toEqual({ runtimes: [] });
    const identity = await newIdentity();
    const item = SharedRegistryItemSchema.parse({
      format: 'ferretry-catalog-item',
      version: 1,
      kind: 'tool',
      publisher: identity.daemonId,
      registryId: REGISTRY_ID,
      itemId: `itm_${'t'.repeat(22)}`,
      itemVersion: 1,
      name: 'example',
      summary: 'Example with skill',
      package: {
        source: {
          type: 'registry',
          publisher: identity.daemonId,
          registryId: REGISTRY_ID,
          itemId: `itm_${'t'.repeat(22)}`,
          version: 1,
        },
        pin: { digest: `sha256:${'a'.repeat(64)}`, size: 100, publishedAt: '2026-10-31T09:00:00.000Z' },
        license: 'MIT',
        parts: providers.map(provider => ({
          id: provider.kind.slice(5),
          kind: provider.kind,
          name: 'example',
          payload: { text: 'example' },
        })),
      },
    });
    const preview = await fx.host.request('POST', `/v1/registry-installs/${scope}/preview`, {
      body: await request(
        identity,
        item,
        scope === 'machine' ? { scope } : { scope, projectRoot: '/project', harness: 'claude' },
      ),
    });
    expect(preview.status).toBe(200);
    expect(state.size).toBe(0);
    // Act
    const apply = fx.host.request('POST', `/v1/registry-installs/${scope}`, {
      body: { previewId: preview.json<{ previewId: string }>().previewId, secretBindings: {} },
    });
    // Assert
    if (failSkill) {
      expect((await apply).status).toBe(500);
      expect(state.size).toBe(0);
      expect((await fx.host.request('GET', '/v1/registry-installs')).json()).toEqual({ installs: [] });
    } else {
      const installed = await apply;
      expect(installed.status).toBe(200);
      expect(state.size).toBe(2);
      const id = installed.json<{ install: { installId: string } }>().install.installId;
      const removed = await fx.host.request('DELETE', `/v1/registry-installs/${scope}/${id}`);
      expect(removed.status).toBe(200);
      expect(state.size).toBe(0);
    }
  });
});

import { describe, it } from 'bun:test';
import should from 'should';
import { registryFileSlug, resolveRegistry, resolveItem } from '../../../../cli/lib/registry/resolve';
import { REGISTRY_ID, registry, MCP_ID, mcpItem, OTHER_REGISTRY_ID, SKILL_ID, skillItem } from './fixtures';

describe('resolving a registry', () => {
  const registries = [registry(), registry({ id: OTHER_REGISTRY_ID, name: 'Other' })];

  it('should find a registry by its id', () => {
    should(resolveRegistry(registries, OTHER_REGISTRY_ID).name).equal('Other');
  });

  it('should find a registry by its exact name', () => {
    should(resolveRegistry(registries, 'Team tools').id).equal(REGISTRY_ID);
  });

  it('should find a registry by its name in any case', () => {
    should(resolveRegistry(registries, ' team TOOLS ').id).equal(REGISTRY_ID);
  });

  it('should prefer the exact name when only a case-insensitive twin also matches', () => {
    const twins = [registry({ name: 'Tools' }), registry({ id: OTHER_REGISTRY_ID, name: 'tools' })];
    should(resolveRegistry(twins, 'tools').id).equal(OTHER_REGISTRY_ID);
  });

  it('should refuse a name two registries share and list their ids', () => {
    const twins = [registry(), registry({ id: OTHER_REGISTRY_ID })];
    should(() => resolveRegistry(twins, 'Team tools')).throw(new RegExp(`${REGISTRY_ID}, ${OTHER_REGISTRY_ID}`));
  });

  it('should refuse a name nobody has', () => {
    should(() => resolveRegistry(registries, 'nope')).throw('no registry "nope"');
  });

  it('should refuse an empty reference', () => {
    should(() => resolveRegistry(registries, '  ')).throw('a registry id or name is required');
  });
});

describe('resolving an item', () => {
  const gone = skillItem({ name: 'old', itemId: `itm_${'o'.repeat(22)}`, withdrawnAt: '2026-10-31T10:00:00.000Z' });
  const target = registry({ items: [skillItem(), mcpItem(), gone] });

  it('should find a live item by id or by name', () => {
    should(resolveItem(target, MCP_ID).name).equal('github');
    should(resolveItem(target, 'pdf-tools').itemId).equal(SKILL_ID);
  });

  it('should find a withdrawn item by its id', () => {
    should(resolveItem(target, gone.itemId).name).equal('old');
  });

  it('should not reach a withdrawn item by name', () => {
    should(() => resolveItem(target, 'old')).throw('no item in Team tools "old"');
  });
});

describe('naming the export file', () => {
  it('should lower-case and join words with hyphens', () => {
    should(registryFileSlug("My Team's Skills!")).equal('my-team-s-skills');
  });

  it('should cut a long name and not leave a trailing hyphen', () => {
    const slug = registryFileSlug(`${'a'.repeat(59)} b`);
    should(slug).equal('a'.repeat(59));
  });

  it('should fall back to registry when nothing usable is left', () => {
    should(registryFileSlug('日本語')).equal('registry');
  });
});

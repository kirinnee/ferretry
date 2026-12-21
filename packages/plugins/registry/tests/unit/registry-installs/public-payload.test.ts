import { expect, test } from 'bun:test';
import { type RegistryReviewItem, registrySecretPlaceholders } from '../../../contract/wire/shared-registry.ts';
import { registryItemReview, registryItemWarnings } from '../../../contract/wire/shared-registry-review.ts';
import { registryItemChanges } from '../../../contract/wire/shared-registry-diff.ts';

test('unsigned skill bytes use the existing full review and diff without a fabricated signed envelope', () => {
  const skill: RegistryReviewItem = {
    kind: 'skill',
    name: 'example',
    summary: 'Example skill',
    skill: { files: [{ path: 'SKILL.md', content: 'Read this whole file.' }] },
  };
  const review = registryItemReview(skill);
  expect(review).toContainEqual({ label: 'Skill file SKILL.md', text: 'Read this whole file.', document: true });
  const changed = registryItemChanges(skill, {
    ...skill,
    skill: { files: [{ path: 'SKILL.md', content: 'New reviewed instructions.' }] },
  });
  expect(changed.entries.some(entry => entry.change === 'changed')).toBe(true);
  expect(registrySecretPlaceholders(skill)).toEqual([]);
  expect(skill).not.toHaveProperty('publisher');
  expect(skill).not.toHaveProperty('registryId');
});

test('unsigned MCP setup uses the existing command review, warnings and explicit secret placeholders', () => {
  const setup: RegistryReviewItem = {
    kind: 'mcp',
    name: 'example',
    summary: 'Example setup',
    mcp: {
      transport: 'command',
      command: 'npx',
      args: ['-y', 'example-mcp@1.2.3'],
      // biome-ignore lint/suspicious/noTemplateCurlyInString: this is the installer's literal secret-name placeholder.
      env: { EXAMPLE_KEY: '${secret:EXAMPLE_KEY}' },
    },
  };
  expect(registrySecretPlaceholders(setup)).toEqual(['EXAMPLE_KEY']);
  expect(
    registryItemReview(setup).some(entry => entry.label === 'Starts' && entry.text.includes('example-mcp@1.2.3')),
  ).toBe(true);
  expect(Array.isArray(registryItemWarnings(setup))).toBe(true);
  expect(setup).not.toHaveProperty('publisher');
  expect(setup).not.toHaveProperty('itemVersion');
});

import { describe, expect, test } from 'bun:test';
import { PLUGIN_TRUST_SENTENCE } from '../../contract/index.ts';

const doc = (name: string): Promise<string> => Bun.file(new URL(`../../../../../docs/${name}`, import.meta.url)).text();

describe('the one boundary sentence is said the same way everywhere', () => {
  test('docs/code-plugins.md and docs/security.md quote it word for word, on one line', async () => {
    for (const name of ['code-plugins.md', 'security.md']) {
      const text = await doc(name);
      expect(
        text.split('\n').some(line => line.includes(PLUGIN_TRUST_SENTENCE)),
        name,
      ).toBe(true);
    }
  });

  test('it says best-effort, not a jail, and names what a real boundary needs; it never promises a block', () => {
    expect(PLUGIN_TRUST_SENTENCE).toContain('best-effort');
    expect(PLUGIN_TRUST_SENTENCE).toContain('not a jail');
    expect(PLUGIN_TRUST_SENTENCE).toContain('OS limits or a jail');
    expect(PLUGIN_TRUST_SENTENCE).not.toMatch(/refuse|blocks|prevents|guarantee/iu);
  });
});

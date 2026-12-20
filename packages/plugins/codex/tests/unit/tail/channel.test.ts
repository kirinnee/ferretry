import { expect, test } from 'bun:test';
import { codexTailImplementation } from '../../../tail/index.ts';

test('the Codex Tail registration offers its app-server route before the pane fallback', () => {
  expect(codexTailImplementation.channels).toEqual(['app-server', 'typed']);
  expect(codexTailImplementation.translator.harness).toBe(codexTailImplementation.plugin);
});

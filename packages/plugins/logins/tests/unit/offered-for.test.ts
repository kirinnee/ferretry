import { expect, test } from 'bun:test';
import { offeredFor } from '../../contract/offered-for.ts';

const ALL = ['claude-code', 'codex', 'opencode', 'kiro'] as const;

test("a maker's own key is offered for the maker's agent only, by its preset catalog or declared provider", () => {
  expect(offeredFor({ harnesses: ALL, catalog: 'anthropic' })).toEqual(['claude-code']);
  expect(offeredFor({ harnesses: ALL, catalog: 'openai' })).toEqual(['codex']);
  expect(offeredFor({ harnesses: ALL, provider: 'anthropic' })).toEqual(['claude-code']);
  expect(offeredFor({ harnesses: ALL, provider: 'openai' })).toEqual(['codex']);
});

test('the open makers and own addresses are offered for every agent they drive (absent)', () => {
  for (const catalog of [
    'zai-glm',
    'minimax',
    'deepseek',
    'kimi',
    'qwen-coding-plan',
    'openrouter',
    'mistral',
    'litellm',
    undefined,
  ]) {
    expect(offeredFor({ harnesses: ALL, catalog })).toBeUndefined();
  }
});

test('it never invents an agent and never narrows a login that drives one agent', () => {
  expect(offeredFor({ harnesses: ['claude-code'], catalog: 'anthropic' })).toBeUndefined();
  expect(offeredFor({ harnesses: ['codex', 'opencode'], catalog: 'anthropic' })).toBeUndefined();
});

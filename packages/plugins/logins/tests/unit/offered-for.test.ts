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
  for (const catalog of ['zai-glm', 'zai', 'litellm', 'gateway', undefined]) {
    expect(offeredFor({ harnesses: ALL, catalog })).toBeUndefined();
  }
});

test('it never invents an agent and never narrows a login that drives one agent', () => {
  expect(offeredFor({ harnesses: ['claude-code'], catalog: 'anthropic' })).toBeUndefined();
  expect(offeredFor({ harnesses: ['codex', 'opencode'], catalog: 'anthropic' })).toBeUndefined();
});

const WITH_OPENCODE = ['claude-code', 'codex', 'opencode', 'dsh'] as const;

test('OpenCode is not offered for a maker whose preset has no opencode half: DeepSeek, MiniMax, Kimi, OpenRouter, Qwen, Mistral', () => {
  for (const catalog of ['deepseek', 'minimax', 'kimi', 'openrouter', 'qwen', 'mistral-codex'])
    expect(offeredFor({ harnesses: WITH_OPENCODE, catalog, opencodeHalf: false })).toEqual([
      'claude-code',
      'codex',
      'dsh',
    ]);
});

test('it is the preset’s own fact that decides: a preset with the half (GLM), a login that holds one, or no preset at all offers OpenCode', () => {
  expect(offeredFor({ harnesses: WITH_OPENCODE, catalog: 'zai', opencodeHalf: true })).toBeUndefined();
  expect(offeredFor({ harnesses: WITH_OPENCODE, catalog: 'deepseek', opencodeHalf: true })).toBeUndefined();
  expect(offeredFor({ harnesses: WITH_OPENCODE, catalog: 'deepseek' })).toBeUndefined();
  expect(offeredFor({ harnesses: WITH_OPENCODE, catalog: undefined, opencodeHalf: false })).toBeUndefined();
});

test('an own address keeps OpenCode, and a login that drives only OpenCode is never emptied', () => {
  expect(offeredFor({ harnesses: WITH_OPENCODE, catalog: 'gateway', opencodeHalf: false })).toBeUndefined();
  expect(offeredFor({ harnesses: ['opencode'], catalog: 'deepseek', opencodeHalf: false })).toBeUndefined();
  expect(offeredFor({ harnesses: ['claude-code', 'codex'], catalog: 'deepseek', opencodeHalf: false })).toBeUndefined();
});

test('Anthropic and OpenAI stay as they are: their own agent only, whatever the half', () => {
  expect(offeredFor({ harnesses: WITH_OPENCODE, catalog: 'anthropic', opencodeHalf: false })).toEqual(['claude-code']);
  expect(offeredFor({ harnesses: WITH_OPENCODE, catalog: 'openai', opencodeHalf: false })).toEqual(['codex']);
});

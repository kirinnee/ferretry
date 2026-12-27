import { describe, expect, test } from 'bun:test';
import { planWarning, planWarnings, type PlanLoginFacts } from '../../contract/plan-rules.ts';

/** A coding plan is said, never stopped: one plain line for an agent that is not on the maker's list, and nothing else. */
const GLM =
  'Z.ai allows this plan only in Claude Code, Codex, OpenCode and other tools on its list. Used here, Z.ai may block your account.';
const QWEN =
  'Alibaba allows this plan only in Claude Code, OpenCode and other coding tools on its list. Used here, Alibaba may block your key.';

const login = (preset: string | undefined, address: string | undefined): PlanLoginFacts => ({
  environment: {
    ...(preset === undefined ? {} : { preset: { id: preset } }),
    variables: [
      { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret' },
      ...(address === undefined ? [] : [{ name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: address }]),
    ],
  },
});

const glm = login('zai-glm', 'https://api.z.ai/api/anthropic');
const qwen = login('qwen-coding-plan', 'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic');

describe('the Z.ai GLM Coding Plan', () => {
  test('is said for the agents not on its list: Copilot, Ferretry Free, Ferretry Strict', () => {
    for (const agent of ['copilot', 'ferretry-free', 'ferretry-strict']) expect(planWarning(glm, agent)).toBe(GLM);
  });

  test('is not said for the agents on its list', () => {
    for (const agent of ['claude-code', 'codex', 'opencode']) expect(planWarning(glm, agent)).toBeUndefined();
  });

  test('is said for the plan’s own addresses and for no other of Z.ai’s', () => {
    expect(planWarning(login('zai-glm', 'https://api.z.ai/api/coding/paas/v4'), 'copilot')).toBe(GLM);
    expect(planWarning(login('zai-glm', 'https://api.z.ai/api/paas/v4'), 'copilot')).toBeUndefined();
  });
});

describe('the Qwen Coding Plan (Alibaba Model Studio)', () => {
  test('is said for Copilot and the built-in agents, not for Claude Code or OpenCode', () => {
    for (const agent of ['copilot', 'ferretry-free', 'ferretry-strict']) expect(planWarning(qwen, agent)).toBe(QWEN);
    for (const agent of ['claude-code', 'opencode']) expect(planWarning(qwen, agent)).toBeUndefined();
  });

  test('is said at the plan’s hosts only: a Token Plan or pay-as-you-go address gets no line', () => {
    expect(
      planWarning(login('qwen-coding-plan', 'https://coding.dashscope.aliyuncs.com/apps/anthropic'), 'copilot'),
    ).toBe(QWEN);
    expect(
      planWarning(login('qwen-coding-plan', 'https://dashscope.aliyuncs.com/compatible-mode/v1'), 'copilot'),
    ).toBeUndefined();
  });
});

describe('no other login gets a line', () => {
  test('an own address, a key paid by use, any other maker, no preset, an unreadable address', () => {
    expect(planWarning(login('litellm', 'https://gateway.example/anthropic'), 'ferretry-free')).toBeUndefined();
    expect(planWarning(login('zai-glm', 'https://gateway.example/anthropic'), 'ferretry-free')).toBeUndefined();
    expect(planWarning(login('deepseek', 'https://api.deepseek.com/anthropic'), 'copilot')).toBeUndefined();
    expect(planWarning(login('anthropic-api-key', 'https://api.anthropic.com'), 'copilot')).toBeUndefined();
    expect(planWarning(login(undefined, 'https://api.z.ai/api/anthropic'), 'copilot')).toBeUndefined();
    expect(planWarning(login('zai-glm', 'not an address'), 'copilot')).toBeUndefined();
    expect(planWarning(login('zai-glm', undefined), 'copilot')).toBeUndefined();
    expect(planWarning({}, 'copilot')).toBeUndefined();
  });
});

test('a list of agents gets a line for each that has one', () => {
  expect(planWarnings(glm, ['claude-code', 'copilot', 'ferretry-free'])).toEqual({
    copilot: GLM,
    'ferretry-free': GLM,
  });
  expect(planWarnings(glm, ['claude-code', 'codex', 'opencode'])).toEqual({});
});

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';
import { NUDGE, SUMMARY_RULES, SUMMARY_TEMPLATE } from '../../../agent/modes/strict/compaction/summary.ts';
import {
  environmentBlock,
  FAMILY_TEXT,
  familyOf,
  familyPrompt,
  referencesBlock,
  systemParts,
} from '../../../agent/modes/strict/families.ts';
import { MAX_STEPS_PROMPT } from '../../../agent/modes/strict/steps.ts';
import { MODEL } from './support.ts';

const sha = (value: string): string => createHash('sha256').update(value).digest('hex');
const prompt = (name: string): string =>
  readFileSync(new URL(`../../../agent/modes/strict/prompts/${name}`, import.meta.url), 'utf8');

/** SHA-256 of each pinned upstream file at anomalyco/opencode@f4e363c (v1.19.6), `session/prompt/`. */
const PINNED_V1: Readonly<Record<string, string>> = {
  'anthropic.txt': '8324e4cf58eb45d4d9d6fd120f5e8da59e0548de48e7e6aefcdfbf2923f40b4e',
  'beast.txt': 'a384d7b485829c1fe43bd6deaae10466db2c16b8cba045764538974f737958ba',
  'build-switch.txt': '5e3db616a685a3dfaaf95fb86ae6e2acfbdf520bda60f7b27f727d2a88ba8a25',
  'codex.txt': 'c30bca40693a47965e25ceac3f02d3709712af7abeab1278bba53a9efcffa928',
  'default.txt': '962fbf3cb3ec659c9a5244425ee2e7bb141ad4428f489a630a7738566880dc6a',
  'gemini.txt': '921750803b0314b88b8adc996e2afcf1a61fd7d9dd6dfcf812baeadac1468cf3',
  'gpt-astra.txt': '46d386ea8dd8db5734d06f6ec1d04c566f1224b1afa5bc5b0ccefd6f853281f9',
  'gpt.txt': '83a66a46a5febbc21454161d5f053638b22d25d95e09d77b8f6da33debc848ad',
  'kimi.txt': 'ade9199b00df5aa3b51bb02b8e8c711f3e0de224345aef7df9f31d3ea08a5bc7',
  'meta.txt': '9068607ce8bbb3f9b09531d8114fc16e1724de96cd1e364565c9f6f6b2b61df3',
  'plan-mode.txt': '473381e8f20d054fa24ed3631a3b741a4fd432dadb8a0f0925f73d94a6e2866c',
  'plan.txt': '455db97e0d21e8097c2afb539d167b4b2483e99b585dbc4fff23cafd4a3029b8',
  'trinity.txt': '0019dc1d018d08c1b5a065d10896e22d2615d33580088f44aefc3a042a46ebe2',
};

describe('the ported prompt files', () => {
  it('should be byte-identical to the pinned OpenCode v1.19.6 files', () => {
    for (const [name, expected] of Object.entries(PINNED_V1))
      expect({ name, sha: sha(prompt(name)) }).toEqual({ name, sha: expected });
  });

  it('should hand each family its own file, unchanged except Meta’s model name', () => {
    expect(FAMILY_TEXT.anthropic).toBe(prompt('anthropic.txt'));
    expect(FAMILY_TEXT.beast).toBe(prompt('beast.txt'));
    expect(FAMILY_TEXT.codex).toBe(prompt('codex.txt'));
    expect(FAMILY_TEXT.default).toBe(prompt('default.txt'));
    expect(FAMILY_TEXT.gemini).toBe(prompt('gemini.txt'));
    expect(FAMILY_TEXT.gpt).toBe(prompt('gpt.txt'));
    expect(FAMILY_TEXT['gpt-astra']).toBe(prompt('gpt-astra.txt'));
    expect(FAMILY_TEXT.kimi).toBe(prompt('kimi.txt'));
    expect(FAMILY_TEXT.meta).toBe(prompt('meta.txt'));
    expect(FAMILY_TEXT.trinity).toBe(prompt('trinity.txt'));
  });
});

describe('the ported compaction and max-steps texts', () => {
  // SHA-256 of the string VALUES as evaluated from anomalyco/opencode@36ba068 compaction.ts and f4e363c max-steps.ts.
  it('should match the pinned upstream strings', () => {
    expect(sha(SUMMARY_TEMPLATE)).toBe('4b4ee1e3a9a78d7b023efc88df387bc18947ffdfb99cdc479c4e0f5aed4ae7a8');
    expect(sha(SUMMARY_RULES)).toBe('1f4051248dc36dac27e9b03719ad3e7496c008c38eb5a8ef9d181d49baa619da');
    expect(sha(NUDGE)).toBe('d1a1678e2e5a2f1de5218a291c656f5ad4a07a0a9f393b75ac3fe5b44d249f78');
    expect(sha(MAX_STEPS_PROMPT)).toBe('a22542c356f74bfe3f8edc3f2251f6d5b3ee2e21746040eb602fa57283397404');
  });
});

describe('familyOf', () => {
  const id = (apiId: string, providerId = 'x') => familyOf({ apiId, providerId });

  it('should route by model-id substring in upstream order', () => {
    expect(id('claude-opus-5-5')).toBe('anthropic');
    expect(id('gpt-4o')).toBe('beast');
    expect(id('o3-mini')).toBe('beast');
    expect(id('gpt-5.2')).toBe('gpt');
    expect(id('gpt-5-codex')).toBe('codex');
    expect(id('gpt-6.2-sol')).toBe('gpt-astra');
    expect(id('gpt-6-codex')).toBe('gpt-astra');
    expect(id('gemini-3-pro')).toBe('gemini');
    expect(id('muse-spark')).toBe('meta');
    expect(id('Arcee-Trinity-Large')).toBe('trinity');
    expect(id('Kimi-K3')).toBe('kimi');
    expect(id('deepseek-v4-pro')).toBe('default');
  });

  it('should send every model of a Kimi provider to the Kimi prompt', () => {
    expect(id('anything', 'moonshotai')).toBe('kimi');
    expect(id('anything', 'moonshotai-cn')).toBe('kimi');
    expect(id('anything', 'kimi-for-coding')).toBe('kimi');
  });

  it('should let the first matching rule win', () => {
    expect(id('muse-claude')).toBe('meta');
    expect(id('o1-claude')).toBe('beast');
    expect(id('gpt-claude')).toBe('gpt');
    expect(id('gemini-claude')).toBe('gemini');
    expect(id('gemini')).toBe('default');
  });

  it('should name the Meta model in its prompt', () => {
    const spark = familyPrompt({ apiId: 'muse-spark', providerId: 'meta' });
    const glimmer = familyPrompt({ apiId: 'muse-glimmer', providerId: 'meta' });
    expect(spark).toContain('You are powered by Muse Spark, a large language model trained by Meta MSL.');
    expect(glimmer).toContain('Muse Glimmer');
    expect(spark).not.toContain('{{MODEL_NAME}}');
  });
});

describe('the system parts', () => {
  const env = {
    directory: '/work/app',
    worktree: '/work',
    isGitRepo: true,
    platform: 'linux',
    now: new Date('2026-12-08T12:00:00Z'),
  };

  it('should write the environment block line for line as upstream', () => {
    expect(environmentBlock(MODEL, env)).toBe(
      [
        'You are powered by the model named claude-opus-5-5. The exact model ID is anthropic/claude-opus-5-5',
        'Here is some useful information about the environment you are running in:',
        '<env>',
        '  Working directory: /work/app',
        '  Workspace root folder: /work',
        '  Is directory a git repo: yes',
        '  Platform: linux',
        `  Today's date: ${env.now.toDateString()}`,
        '</env>',
      ].join('\n'),
    );
  });

  it('should order family prompt, environment, references, instruction files, MCP, skills', () => {
    const parts = systemParts({
      model: MODEL,
      env,
      references: [{ name: 'docs', path: '/docs', description: 'the docs' }],
      instructions: ['Instructions from: /work/AGENTS.md\nbe kind'],
      mcpInstructions: '<mcp_instructions/>',
      skills: 'skills',
    });
    expect(parts[0]).toBe(FAMILY_TEXT.anthropic);
    expect(parts.slice(1).map(part => part.split('\n')[0])).toEqual([
      expect.stringContaining('You are powered by the model named'),
      'Project references provide additional directories that can be accessed when relevant.',
      'Instructions from: /work/AGENTS.md',
      '<mcp_instructions/>',
      'skills',
    ]);
  });

  it('should leave out references that have no description', () => {
    expect(referencesBlock([{ name: 'a', path: '/a' }])).toBeUndefined();
  });
});

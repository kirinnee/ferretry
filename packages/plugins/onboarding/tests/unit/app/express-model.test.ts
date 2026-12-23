import { describe, expect, it } from 'bun:test';
import { REAL_PROVIDER_PRESET_CATALOG } from '@ferretry/plugin-logins/contract/testing';
import {
  answerProblem,
  backFrom,
  cleanKey,
  HAVES,
  haveOf,
  placeFor,
  readPlace,
  refusedWords,
  tasksOf,
  toolLine,
  whoseKey,
} from '../../../app/features/express/express-model.ts';

const presets = REAL_PROVIDER_PRESET_CATALOG.presets;
const prefixes = presets.map(preset => ({ id: preset.id, keyPrefixes: preset.detect?.keyPrefixes ?? [] }));
const have = (id: string) => {
  const found = haveOf(id);
  if (found === undefined) throw new Error(id);
  return found;
};

describe('what Express offers', () => {
  it('names only presets the shipped catalog offers, each on tools that preset can drive', () => {
    for (const item of HAVES) {
      const preset = presets.find(candidate => candidate.id === item.preset);
      const halves = preset?.halves.filter(half => half.offered.available).map(half => half.harness) ?? [];
      expect({ id: item.id, missing: item.tools.filter(tool => !halves.includes(tool)) }).toEqual({
        id: item.id,
        missing: [],
      });
    }
  });
  it('opens a plan for Claude and ChatGPT, and the key page that knows whose key it is for the rest', () => {
    expect(placeFor(have('claude'))).toEqual({ at: 'plan', have: 'claude' });
    expect(placeFor(have('glm'))).toEqual({ at: 'key', have: 'glm', tool: 'claude-code' });
  });
  it('says which tool runs it before anything is installed', () => {
    expect(toolLine(have('glm'), 'claude-code', false)).toBe(
      'GLM / Z.ai will run in Claude Code. We install it for you.',
    );
    expect(toolLine(have('glm'), 'claude-code', true)).toBe(
      'GLM / Z.ai will run in Claude Code, which is on this computer.',
    );
  });
  it('never says harness, runtime, profile or kernel', () => {
    const words = HAVES.flatMap(item => [
      item.name,
      item.plan?.line ?? '',
      refusedWords(item),
      ...item.tools.map(tool => toolLine(item, tool, undefined)),
      ...tasksOf(item, item.tools[0], 'tool', false).map(task => task.words),
    ]).join(' ');
    expect(words).not.toMatch(/harness|runtime|profile|kernel|wrapper/iu);
  });
});

describe('a pasted key', () => {
  it.each([
    ['  sk-abc \n', 'sk-abc'],
    ['DEEPSEEK_API_KEY=sk-abc', 'sk-abc'],
    ['export OPENAI_API_KEY="sk-abc"', 'sk-abc'],
    ['Bearer sk-abc', 'sk-abc'],
    ['sk-a\nbc', 'sk-abc'],
    ['abc123.def==', 'abc123.def=='],
  ])('%j is read as %j', (pasted, key) => expect(cleanKey(pasted)).toBe(key));
  it('is another company’s only when it plainly says so', () => {
    expect(whoseKey('sk-or-v1-0000', prefixes)?.id).toBe('openrouter');
    expect(whoseKey('sk-ant-api03-0000', prefixes)?.id).toBe('claude');
    expect(whoseKey('sk-proj-0000', prefixes)?.id).toBe('chatgpt');
    // Several companies use a bare "sk-": nobody is guessed and nobody else is asked.
    expect(whoseKey('sk-0f3a9c1b', prefixes)).toBeUndefined();
  });
  it('names the kind of key a company needs when it sells two', () => {
    expect(refusedWords(have('minimax'))).toContain('Token Plan key');
    expect(refusedWords(have('deepseek'))).not.toContain('Plan');
  });
});

describe('the first words', () => {
  it.each([
    ['API Error: 402 Insufficient Balance', 'no money left on your DeepSeek account'],
    ['API Error: 401 {"type":"error"} · Please run /login', 'does not accept this key'],
    ['API Error: 429 Rate limit reached', 'too much right now'],
    ['API Error: 503 Service Unavailable', 'has a problem right now'],
    ['API Error: Unable to connect', 'did not answer. It said: API Error'],
  ])('%j is a problem, never an answer', (said, words) =>
    expect(answerProblem(have('deepseek'), said)).toContain(words),
  );
  it('a greeting is an answer, also one that speaks of errors', () => {
    expect(answerProblem(have('deepseek'), 'Hello! Shall we look at that API Error: 402?')).toBeUndefined();
  });
});

describe('the kept place', () => {
  it('comes back as it was', () => {
    for (const place of [
      { at: 'have' },
      { at: 'plan', have: 'claude' },
      { at: 'key', have: 'kimi', tool: 'codex' },
      { at: 'ready', have: 'glm', tool: 'claude-code', login: 'glm' },
    ] as const)
      expect(readPlace(JSON.stringify(place))).toEqual(place);
  });
  it.each([
    null,
    '',
    '{',
    'null',
    '[]',
    '{"at":"key","have":"nobody","tool":"codex"}',
    '{"at":"key","have":"glm","tool":"codex"}',
    '{"at":"plan","have":"glm"}',
    '{"at":"ready","have":"glm","tool":"claude-code"}',
  ])('%j starts over', raw => expect(readPlace(raw)).toEqual({ at: 'start' }));
  it('Back is always one page', () => {
    expect(backFrom({ at: 'start' })).toBeUndefined();
    expect(backFrom({ at: 'have' })).toEqual({ at: 'start' });
    expect(backFrom({ at: 'key', have: 'claude', tool: 'claude-code' })).toEqual({ at: 'plan', have: 'claude' });
    expect(backFrom({ at: 'key', have: 'glm', tool: 'claude-code' })).toEqual({ at: 'have' });
  });
});

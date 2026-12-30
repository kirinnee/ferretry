import { describe, expect, it } from 'bun:test';
import { REAL_PROVIDER_PRESET_CATALOG } from '@ferretry/plugin-logins/contract/testing';
import {
  answerProblem,
  backFrom,
  cleanKey,
  HAVES,
  haveOf,
  haveAt,
  KEYS_RUN_LINE,
  madeFor,
  pickWith,
  placeFor,
  readPlace,
  refusedWords,
  TILES,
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

describe('the four tiles of "What do you have?"', () => {
  it('are Claude, ChatGPT, Google and Kiro, in the one tool order, the last two leading to the Advanced way with an agent', () => {
    expect(TILES.map(tile => tile.id)).toEqual(['claude', 'chatgpt', 'google', 'kiro']);
    expect(TILES.map(tile => ('agent' in tile ? tile.agent : undefined))).toEqual([
      undefined,
      undefined,
      'antigravity',
      'kiro',
    ]);
    expect(TILES.map(tile => tile.line).slice(2)).toEqual(['Google account, runs Antigravity', 'Kiro account']);
  });
  it('say only the coding agents Express really runs a key in; a Mistral key ends with Codex, not Claude Code', () => {
    expect(KEYS_RUN_LINE).toBe('Runs in Claude Code or Codex.');
    expect(have('mistral').tools).toEqual(['codex']);
    expect(have('glm').tools[0]).toBe('claude-code');
  });
});

describe('the pick the agents page opens with', () => {
  const picked = (said: unknown) => JSON.parse(pickWith(said, 'antigravity'));
  it('is just the agent where nothing was ticked before, or only the default stood', () => {
    expect(picked(undefined)).toEqual({ ticked: ['antigravity'], others: {}, decided: true });
    expect(picked(JSON.stringify({ ticked: ['claude-code'], others: {} }))).toEqual({
      ticked: ['antigravity'],
      others: {},
      decided: true,
    });
    expect(picked('not json')).toEqual({ ticked: ['antigravity'], others: {}, decided: true });
  });
  it('keeps what the person ticked before and adds the agent once', () => {
    const before = JSON.stringify({ ticked: ['codex'], others: { deepseek: 'codex' }, decided: true });
    expect(picked(before)).toEqual({ ticked: ['codex', 'antigravity'], others: { deepseek: 'codex' }, decided: true });
    expect(picked(pickWith(before, 'antigravity')).ticked).toEqual(['codex', 'antigravity']);
  });
});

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

describe('Vercel and Amazon Bedrock stand in the list', () => {
  it('Vercel is a key like the others; Bedrock asks for a profile or a key first; both run in Claude Code', () => {
    expect(placeFor(have('vercel'))).toEqual({ at: 'key', have: 'vercel', tool: 'claude-code' });
    expect(placeFor(have('bedrock'))).toEqual({ at: 'cloud', have: 'bedrock' });
    expect([have('vercel').tools, have('bedrock').tools]).toEqual([['claude-code'], ['claude-code']]);
    const ids = presets.map(preset => preset.id);
    for (const id of ['vercel-ai-gateway', 'amazon-bedrock-api-key', 'amazon-bedrock']) expect(ids).toContain(id);
  });

  it('the Bedrock page comes back after a reload, and Back leads to the question', () => {
    const place = { at: 'cloud', have: 'bedrock' } as const;
    expect(readPlace(JSON.stringify(place))).toEqual(place);
    expect(readPlace(JSON.stringify({ at: 'ask', from: place }))).toEqual({ at: 'ask', from: place });
    expect(readPlace(JSON.stringify({ at: 'cloud', have: 'deepseek' }))).toEqual({ at: 'start' });
    expect(backFrom(place)).toEqual({ at: 'have' });
  });

  it('says what Amazon said, never "this key", for a login that may have none', () => {
    expect(answerProblem(have('bedrock'), 'API Error: 403 no access to the model')).toBe(
      'Amazon Bedrock did not answer. It said: API Error: 403 no access to the model',
    );
    expect(tasksOf(have('bedrock'), 'claude-code', 'tool', false)[0]?.words).toBe('Amazon Bedrock is set up');
  });
});

describe('a login that was taken over', () => {
  const place = { at: 'ready', have: 'taken', tool: 'claude-code', login: 'l', taken: 'Amazon Bedrock' } as const;

  it('carries its provider’s name through a reload', () => {
    expect(readPlace(JSON.stringify(place))).toEqual(place);
    expect(haveAt(place)?.name).toBe('Amazon Bedrock');
    expect(tasksOf(haveAt(place) as never, 'claude-code', 'tool', false)[0]?.words).toBe(
      'Amazon Bedrock is taken over',
    );
    expect(answerProblem(haveAt(place) as never, 'API Error: 403 no')).toContain('It said: API Error: 403 no');
    expect(readPlace(JSON.stringify({ ...place, taken: '' }))).toEqual({ at: 'start' });
    expect(readPlace(JSON.stringify({ at: 'key', have: 'taken', tool: 'claude-code', taken: 'x' }))).toEqual({
      at: 'start',
    });
  });

  it('is never taken away by Back; what Express made itself is', () => {
    expect(madeFor(place)).toEqual({});
    expect(madeFor({ at: 'ready', have: 'claude', tool: 'claude-code', login: 'mine' })).toEqual({});
    expect(madeFor({ at: 'ready', have: 'bedrock', tool: 'claude-code', login: 'bedrock' })).toEqual({
      login: 'bedrock',
    });
    expect(madeFor({ at: 'ready', have: 'vercel', tool: 'claude-code', login: 'v', secret: 'K' })).toEqual({
      login: 'v',
      secret: 'K',
    });
  });
});

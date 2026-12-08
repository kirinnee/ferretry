// Realworld: ONE real two-turn call per login kind. It spends a few cents of the logins whose key variable is set, so it runs
// only with FY_REALWORLD=1 and each case is skipped when its key is absent (CI sets neither). Turn 1 asks for a tool call;
// turn 2 sends the assistant message BACK VERBATIM (thinking signatures, encrypted reasoning, vendor fields) with the tool
// result, which is exactly what a provider rejects when a quirk is wrong. Personal logins only.
//
//   FY_REALWORLD=1 ANTHROPIC_API_KEY=… OPENAI_API_KEY=… DEEPSEEK_API_KEY=… ZAI_API_KEY=… MINIMAX_API_KEY=… bun test --config=bunfig.realworld.toml packages/plugins/ferretry-harness
//
// Models can be overridden with FY_RW_<CASE>_MODEL (CASE = ANTHROPIC, OPENAI, DEEPSEEK, GLM, MINIMAX).
import { describe, expect, test } from 'bun:test';
import { createProvider } from '../../../agent/providers/index.ts';
import type {
  AssistantPart,
  ModelEvent,
  ModelMessage,
  ModelRequest,
  ProviderPlan,
} from '../../../agent/providers/types.ts';

const on = process.env.FY_REALWORLD === '1';
const env = process.env as Record<string, string>;

interface Case {
  readonly name: string;
  readonly plan: ProviderPlan;
  readonly model: string;
  readonly login: string;
}
const cases: readonly Case[] = [
  {
    name: 'ANTHROPIC',
    login: 'Anthropic API key',
    plan: { wire: 'anthropic-messages', keyVar: 'ANTHROPIC_API_KEY' },
    model: 'claude-haiku-5-5',
  },
  {
    name: 'OPENAI',
    login: 'OpenAI API key',
    plan: { wire: 'openai-responses', keyVar: 'OPENAI_API_KEY' },
    model: 'gpt-6.1-sol',
  },
  {
    name: 'DEEPSEEK',
    login: 'DeepSeek key',
    plan: { wire: 'openai-chat', keyVar: 'DEEPSEEK_API_KEY', baseUrl: 'https://api.deepseek.com' },
    model: 'deepseek-v4-flash',
  },
  {
    name: 'GLM',
    login: 'GLM endpoint (Anthropic-compatible)',
    plan: { wire: 'anthropic-messages', keyVar: 'ZAI_API_KEY', baseUrl: 'https://api.z.ai/api/anthropic' },
    model: 'glm-5.4',
  },
  {
    name: 'MINIMAX',
    login: 'MiniMax key (Anthropic-compatible)',
    plan: { wire: 'anthropic-messages', keyVar: 'MINIMAX_API_KEY', baseUrl: 'https://api.minimax.io/anthropic' },
    model: 'MiniMax-M3.1',
  },
];

const echo = {
  name: 'echo',
  description: 'Echo the given text back.',
  input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  kind: 'other',
} as const;

async function run(provider: ReturnType<typeof createProvider>, req: ModelRequest): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  for await (const e of provider.stream(req, AbortSignal.timeout(110_000))) out.push(e);
  return out;
}

describe.skipIf(!on)('one real two-turn call per login kind', () => {
  for (const c of cases) {
    test.skipIf(env[c.plan.keyVar] === undefined || env[c.plan.keyVar] === '')(`${c.login}`, async () => {
      const model = env[`FY_RW_${c.name}_MODEL`] ?? c.model;
      const provider = createProvider(c.plan, env);
      const base: ModelRequest = {
        model,
        system: 'You are a terse test agent.',
        messages: [],
        tools: [echo],
        effort: 'low',
        maxOutputTokens: 2000,
        sessionId: crypto.randomUUID(),
      };
      const first: ModelMessage[] = [
        { role: 'user', content: 'Call the echo tool with text "pong". Write nothing else.' },
      ];
      const one = await run(provider, { ...base, messages: first });
      const call = one.find(e => e.type === 'tool-call');
      expect(call).toMatchObject({ name: 'echo' });
      const stop = one.find((e): e is Extract<ModelEvent, { type: 'stop' }> => e.type === 'stop');
      expect(stop).toBeDefined();
      const usage = one.find(e => e.type === 'usage');
      expect(usage?.type === 'usage' && usage.usage.input > 0 && usage.usage.output > 0).toBe(true);

      const assistant: AssistantPart[] = [...(stop?.message ?? [])];
      const id = call?.type === 'tool-call' ? call.id : '';
      const second: ModelMessage[] = [
        ...first,
        { role: 'assistant', parts: assistant },
        { role: 'tool', callId: id, text: 'pong' },
      ];
      const two = await run(provider, { ...base, messages: second });
      expect(two.some(e => e.type === 'stop')).toBe(true);
    });
  }
});

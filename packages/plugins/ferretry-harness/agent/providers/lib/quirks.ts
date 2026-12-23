// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/providers.py (_chat_target, _chat_sends_reasoning, _chat_effort, _mistral_id, claude_name, NO_ADAPTIVE_THINKING) and anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/provider/transform.ts (claude tool-id scrub, mistral id scrub) — MIT, Copyright (c) Microsoft Corporation. / Copyright (c) 2025 opencode. Changes: TypeScript, one table of host and model facts per provider family.

/**
 * The places two "OpenAI-compatible" or "Anthropic-compatible" services differ. Everything here is a PURE function of the
 * base URL's host and the model name, so a quirk is a line in a test, never a branch in an adapter.
 */

export interface Target {
  readonly host: string;
  /** The model name as given, lower-cased (`anthropic/claude-opus-5-5`). */
  readonly raw: string;
  /** The last path segment without a `@account` tail (`claude-opus-5-5`). */
  readonly slug: string;
}

export function targetOf(baseUrl: string, model: string): Target {
  let host = '';
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    host = '';
  }
  const raw = model.toLowerCase();
  const slug = (raw.split('/').pop() ?? raw).split('@')[0] ?? raw;
  return { host, raw, slug };
}

const hostIs = (host: string, ...names: readonly string[]): boolean =>
  names.some(n => host === n || host.endsWith(`.${n}`));

const INTERLEAVED_HOSTS = [
  'deepseek.com',
  'moonshot.ai',
  'moonshot.cn',
  'kimi.ai',
  'kimi.com',
  'bigmodel.cn',
  'z.ai',
  'minimax.io',
  'minimax.cn',
  'minimaxi.com',
  'aliyuncs.com',
  'qwencloud.com',
] as const;
const INTERLEAVED_MODEL =
  /^(?:deepseek-(?:reasoner|r\d|v3\.2|v[4-9]|flash)|kimi-k[2-9]|glm-(?:4\.[5-9]|[5-9])|minimax-m[2-9]|qwen[3-9]|qwq)/i;
const FILL_EMPTY_HOSTS = [
  'deepseek.com',
  'moonshot.ai',
  'moonshot.cn',
  'kimi.ai',
  'kimi.com',
  'bigmodel.cn',
  'z.ai',
] as const;
const FILL_EMPTY_MODEL = /^(?:deepseek-(?:reasoner|r\d|v[4-9])|kimi-k[2-9]|glm-)/i;
const MISTRAL_MODELS = ['mistral', 'codestral', 'devstral', 'ministral', 'pixtral', 'mixtral'] as const;

export const isOpenRouter = (t: Target): boolean => t.host.includes('openrouter.ai');
export const isMistral = (t: Target): boolean =>
  t.host.endsWith('mistral.ai') || MISTRAL_MODELS.some(m => t.slug.startsWith(m));
export const isClaudeName = (model: string): boolean => model.toLowerCase().includes('claude-');
export const isAnthropicHost = (t: Target): boolean => t.host === 'api.anthropic.com';
/** Z.ai (GLM), whose cache is found again only by calls that name one session. */
export const isZaiHost = (t: Target): boolean => hostIs(t.host, 'z.ai', 'bigmodel.cn');

/**
 * The two first-party APIs, whose wires are known to take `tool_choice: none`. A compatible service (DeepSeek, GLM, MiniMax, a local server)
 * may answer it with a 400 or ignore it, so the last-step flag is sent to these two only; elsewhere the step cap in the turn loop holds
 * the line by itself.
 */
export const isFirstPartyHost = (t: Target): boolean => isAnthropicHost(t) || t.host === 'api.openai.com';

/** The Claude model name inside a gateway's (`my-gateway-claude-opus-5-5` → `claude-opus-5-5`). */
function claudeName(model: string): string {
  const i = model.indexOf('claude-');
  return i >= 0 ? model.slice(i) : model;
}

const NO_ADAPTIVE_THINKING = [
  'claude-haiku-4-5',
  'claude-sonnet-4-5',
  'claude-opus-4-5',
  'claude-opus-4-1',
  'claude-opus-4-0',
  'claude-sonnet-4-0',
  'claude-3',
] as const;

/** Claude models from before adaptive thinking (they take no `thinking` / `effort` fields from us, as in Freehand). */
export const lacksAdaptiveThinking = (model: string): boolean =>
  NO_ADAPTIVE_THINKING.some(p => claudeName(model).toLowerCase().startsWith(p));

/** A safe `max_tokens` for a Claude model that lacks adaptive thinking; the smallest one when the model is not recognised. */
export function oldClaudeMaxTokens(model: string): number {
  const m = claudeName(model).toLowerCase();
  if (/^claude-3-[57]-/.test(m)) return 8192;
  if (m.startsWith('claude-3')) return 4096;
  if (m.startsWith('claude-opus-4-0') || m.startsWith('claude-opus-4-1')) return 32_000;
  return 64_000;
}

/**
 * `[send earlier reasoning back, fill an empty `reasoning_content` on tool-call turns]`. DeepSeek, Moonshot/Kimi, Z.ai/GLM,
 * MiniMax and Qwen expect earlier reasoning back during tool-call turns (DeepSeek and Kimi answer 400 when the field is
 * missing); OpenRouter verifies `reasoning_details`; a generic compatible server often rejects unknown assistant fields.
 */
export function chatSendsReasoning(t: Target, hasReasoningDetails: boolean): { send: boolean; fillEmpty: boolean } {
  const interleaved =
    INTERLEAVED_HOSTS.some(h => hostIs(t.host, h)) || INTERLEAVED_MODEL.test(t.slug) || hasReasoningDetails;
  const fillEmpty = FILL_EMPTY_HOSTS.some(h => hostIs(t.host, h)) || FILL_EMPTY_MODEL.test(t.slug);
  return { send: interleaved || isOpenRouter(t), fillEmpty };
}

type Fields = Record<string, unknown>;

/** The reasoning-effort fields a chat endpoint wants, by its own names (`request.extra` overrides them). */
export function chatEffortFields(effort: string | undefined, t: Target): Fields {
  if (effort === undefined || effort === '') return {};
  const { host, slug } = t;
  const off = effort === 'none' || effort === 'off';
  if (isOpenRouter(t)) return { reasoning: { effort: off ? 'none' : effort } };
  if (host.endsWith('.mistral.ai') && slug.startsWith('deepseek-v4'))
    return { reasoning_effort: off ? 'none' : effort };
  if (host.endsWith('deepseek.com') || /^(?:deepseek-reasoner|deepseek-v3\.2|deepseek-v4)/.test(slug)) {
    if (off) return { thinking: { type: 'disabled' } };
    const out: Fields = { thinking: { type: 'enabled' } };
    if (slug.startsWith('deepseek-v4') || slug.startsWith('deepseek-flash')) out.reasoning_effort = effort;
    return out;
  }
  if (hostIs(host, 'moonshot.ai', 'moonshot.cn', 'kimi.ai', 'kimi.com') || /^kimi-k[23]/.test(slug)) {
    if (slug.startsWith('kimi-k3')) return off ? {} : { reasoning_effort: effort };
    if (slug.startsWith('kimi-k2.7')) return { thinking: { type: 'enabled' } };
    if (slug.startsWith('kimi-k2.5') || slug.startsWith('kimi-k2.6'))
      return { thinking: { type: off ? 'disabled' : 'enabled' } };
    return {};
  }
  if (hostIs(host, 'bigmodel.cn', 'z.ai') || /^glm-(?:4\.5|4\.6|4\.7|5)/.test(slug)) {
    if (/^glm-(?:5\.[3-9]|[6-9])/.test(slug)) {
      // GLM-5.3 and later always think; "disabled" is an error there.
      return off ? { thinking: { type: 'enabled' } } : { thinking: { type: 'enabled' }, reasoning_effort: effort };
    }
    if (slug.startsWith('glm-5.2') && !off) return { thinking: { type: 'enabled' }, reasoning_effort: effort };
    return { thinking: { type: off ? 'disabled' : 'enabled' } };
  }
  if (slug === 'minimax-m4' && ['api.minimax.io', 'api.minimax.cn', 'api.minimaxi.com'].includes(host)) {
    // M4 always reasons adaptively; none/off are not valid values.
    return ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? { reasoning_effort: effort } : {};
  }
  if (hostIs(host, 'minimax.io', 'minimax.cn', 'minimaxi.com') || /^minimax-m[23]/.test(slug)) {
    if (slug.startsWith('minimax-m3.1')) return off ? {} : { reasoning_effort: effort }; // always thinks; none -> 400
    if (slug.startsWith('minimax-m3')) return { thinking: { type: off ? 'disabled' : 'adaptive' } };
    return {}; // MiniMax-M2.x always thinks
  }
  if (hostIs(host, 'aliyuncs.com', 'qwencloud.com')) {
    if (off) return { enable_thinking: false };
    const out: Fields = { enable_thinking: true };
    if (slug.startsWith('qwen3.8') || slug.startsWith('qwen4')) out.reasoning_effort = effort;
    return out;
  }
  if (host.endsWith('mistral.ai') || /^(?:mistral-large-4|mistral-medium-26|mistral-medium-3)/.test(slug)) {
    if (slug.startsWith('mistral-large-4')) return off ? {} : { reasoning_effort: effort };
    if (slug.startsWith('mistral-medium-26') || slug.startsWith('mistral-medium-3'))
      return { reasoning_effort: off ? 'none' : effort };
    return {};
  }
  if (host.endsWith('groq.com') && (slug.startsWith('gpt-oss') || slug.startsWith('qwen3'))) {
    if (off) return slug.startsWith('qwen3') ? { reasoning_effort: 'none' } : {};
    return { reasoning_effort: effort };
  }
  const google = host.includes('generativelanguage.googleapis.com');
  if (google || /^(?:gemini-2\.5|gemini-3|gemini-4|o1|o3|o4|gpt-5|gpt-6|grok-3-mini|grok-4|qwen3|qwen4)/.test(slug)) {
    if (off && google) return {};
    return { reasoning_effort: effort };
  }
  return {};
}

/** Models that want `max_completion_tokens` instead of `max_tokens`. */
export const usesCompletionTokens = (t: Target): boolean => /^(?:o1|o3|o4|gpt-5|gpt-6)/.test(t.slug);

/** Mistral wants a tool-call id of exactly nine alphanumerics; the mapping keeps the ids of a call and its result equal. */
export function mistralId(raw: string, mapping: Map<string, string>, hash: (s: string) => string): string {
  const known = mapping.get(raw);
  if (known !== undefined) return known;
  const clean = raw.replace(/[^a-zA-Z0-9]/g, '');
  let candidate = (clean.length >= 9 ? clean.slice(0, 9) : (clean + hash(raw)).slice(0, 9)) || 'call00001';
  const used = new Set(mapping.values());
  while (used.has(candidate)) candidate = hash(`${candidate}x`).slice(0, 9);
  mapping.set(raw, candidate);
  return candidate;
}

/** Anthropic accepts tool-call ids of `[a-zA-Z0-9_-]` only (OpenCode scrubs them for every Claude model). */
export const scrubClaudeId = (id: string): string => id.replace(/[^a-zA-Z0-9_-]/g, '_');

/** A lone UTF-16 surrogate makes some providers answer 400 on the whole request; replace it (OpenCode `sanitizeSurrogates`). */
export const sanitizeSurrogates = (s: string): string =>
  s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');

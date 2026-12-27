/**
 * A TEST-ONLY FAKE ACP AGENT: JSON-RPC lines on stdin and stdout, as an `agy acp`-style agent speaks them (S1/S6 spikes; no
 * model, no sign-in). Methods: initialize, authenticate, session/new, session/prompt (streams `agent_message_chunk` updates,
 * then answers `stopReason`), session/cancel (a notification: the running prompt ends `cancelled`), session/load (replays),
 * session/resume (no replay) and session/request_permission (an agent → client request). Anything else is `-32601`.
 *
 * `FakeAcpAgent` is pure: `receive(line)` returns the lines to write. A prompt is replied to whole and at once (`chunks` of
 * `reply` words), because the rig, not a clock, decides when the agent speaks. `bin.ts` is the stdio wrapper a ferret can launch.
 */
import { z } from 'zod';

const RequestSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export interface AcpOptions {
  /** The words an agent says to every prompt, one chunk per word. */
  readonly reply: string;
  /**
   * An agent that lists models and says which model it runs in every reply. `take` takes `session/set_config_option` any time;
   * `listed` takes it only before its first prompt (at launch) and refuses it afterwards, as an agent that cannot change model live.
   */
  readonly configurable?: 'take' | 'listed';
}

export class FakeAcpAgent {
  readonly #history = new Map<string, string[]>();
  readonly #options = new Map<string, string>();
  #prompted = false;
  #serial = 0;

  #next(): number {
    this.#serial += 1;
    return this.#serial;
  }
  constructor(private readonly options: AcpOptions) {}

  receive(line: string): readonly string[] {
    if (line.trim() === '') return [];
    const parsed = RequestSchema.safeParse(JSON.parse(line));
    if (!parsed.success) return [];
    const { id, method, params } = parsed.data;
    const result = (value: unknown): string => JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result: value });
    const update = (session: string, kind: string, body: string): string =>
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: session, update: { sessionUpdate: kind, content: { type: 'text', text: body } } },
      });
    const notFound = JSON.stringify({
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code: -32601, message: `method not found: ${method}` },
    });
    const session = typeof params?.sessionId === 'string' ? params.sessionId : '';
    switch (method) {
      case 'initialize':
        return [result({ protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] })];
      case 'authenticate':
        return [result({})];
      case 'session/new': {
        const created = `sess-${this.#next()}`;
        this.#history.set(created, []);
        return [
          result({
            sessionId: created,
            ...(this.options.configurable !== undefined
              ? {
                  models: {
                    currentModelId: this.#options.get('model') ?? 'gemini-3.8-flash',
                    availableModels: [
                      { modelId: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
                      { modelId: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
                    ],
                  },
                }
              : {}),
          }),
        ];
      }
      case 'session/prompt': {
        this.#prompted = true;
        const said = [
          ...this.options.reply.split(' '),
          ...(this.options.configurable !== undefined ? [`[model ${this.#options.get('model') ?? 'default'}]`] : []),
        ];
        this.#history.get(session)?.push(...said);
        return [
          ...said.map(word => update(session, 'agent_message_chunk', `${word} `)),
          result({ stopReason: 'end_turn' }),
        ];
      }
      case 'session/set_config_option': {
        if (this.options.configurable === undefined || (this.options.configurable === 'listed' && this.#prompted))
          return [notFound];
        if (typeof params?.configId === 'string' && typeof params.value === 'string')
          this.#options.set(params.configId, params.value);
        return [result({ configOptions: [...this.#options].map(([id, currentValue]) => ({ id, currentValue })) })];
      }
      case 'session/cancel':
        return [];
      case 'session/load':
        return [
          ...(this.#history.get(session) ?? []).map(word => update(session, 'agent_message_chunk', `${word} `)),
          result({}),
        ];
      case 'session/resume':
        return [result({})];
      case 'session/request_permission':
        return [
          JSON.stringify({
            jsonrpc: '2.0',
            id: 'perm-1',
            method: 'session/request_permission',
            params: { sessionId: session },
          }),
        ];
      default:
        return [
          JSON.stringify({
            jsonrpc: '2.0',
            id: id ?? null,
            error: { code: -32601, message: `method not found: ${method}` },
          }),
        ];
    }
  }
}

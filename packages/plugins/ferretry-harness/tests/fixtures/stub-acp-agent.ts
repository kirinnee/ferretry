/**
 * A tiny ACP agent process for the benchmark client's unit tests. `STUB` picks what it does:
 *   ok           answers everything: asks one permission, reports a tool call and a compaction, ends the turn with usage
 *   meta-usage   like ok, but the turn's result carries no usage and one update does (under the Ferretry meta key)
 *   no-options   asks a permission with no options at all
 *   exit         dies at once with a message on stderr that names STUB_SECRET
 *   hang         reads and never answers
 *   init-error / session-error / prompt-error   answer that one request with an error
 */
import { META_NS } from '../../contract/index.ts';

const mode = process.env.STUB ?? 'ok';
const send = (message: Record<string, unknown>): void =>
  void process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const update = (value: Record<string, unknown>): void =>
  send({ method: 'session/update', params: { sessionId: 's1', update: value } });

if (mode === 'exit') {
  process.stderr.write(`boom ${process.env.STUB_SECRET}\n`);
  process.exit(3);
}

let promptId: number | string | undefined;
const finish = (): void => {
  update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'bash', kind: 'execute', status: 'pending' });
  update({ sessionUpdate: 'ferretry_compaction' });
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
  if (mode === 'meta-usage') {
    update({ sessionUpdate: 'usage_update', _meta: { [META_NS]: { usage: { inputTokens: 7, outputTokens: 3 } } } });
    send({ id: promptId, result: { stopReason: 'end_turn' } });
  } else send({ id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 2 } } });
};

let held = '';
for await (const chunk of Bun.stdin.stream()) {
  held += new TextDecoder().decode(chunk);
  for (let feed = held.indexOf('\n'); feed >= 0; feed = held.indexOf('\n')) {
    const line = held.slice(0, feed).trim();
    held = held.slice(feed + 1);
    if (line === '') continue;
    const message = JSON.parse(line) as { id?: number | string; method?: string; result?: unknown };
    if (mode === 'hang') continue;
    if (message.method === 'initialize')
      send(
        mode === 'init-error'
          ? { id: message.id, error: { code: -32000, message: 'no thanks' } }
          : { id: message.id, result: { protocolVersion: 1 } },
      );
    else if (message.method === 'session/new')
      send(
        mode === 'session-error'
          ? { id: message.id, error: { code: -32000, message: 'no session' } }
          : { id: message.id, result: { sessionId: 's1' } },
      );
    else if (message.method === 'session/prompt') {
      promptId = message.id;
      if (mode === 'prompt-error') send({ id: message.id, error: { code: -32000, message: 'model said no' } });
      else {
        // an unknown request from the agent, then the permission ask the client must answer
        send({ id: 'x1', method: 'fs/read_text_file', params: {} });
        send({
          id: 'p1',
          method: 'session/request_permission',
          params: mode === 'no-options' ? { options: [] } : { options: [{ optionId: 'ok', kind: 'allow_once' }] },
        });
      }
    } else if (message.id === 'p1') finish();
    else if (message.method === 'session/close') process.exit(0);
  }
}

// A MADE-UP ACP program: speaks Agent Client Protocol v1 over stdio. On a prompt "CASE <name>" it asks ONE permission of that shape, waits for the answer, writes the answer to $FAKE_ACP_LOG, and ends the turn.
import { appendFileSync } from 'node:fs';
const LOG = process.env.FAKE_ACP_LOG ?? '/tmp/fake-acp.log';
const send = (m: Record<string, unknown>): void => void process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const log = (o: unknown): void => appendFileSync(LOG, JSON.stringify(o) + '\n');
const SID = 'sess-made-up';
const LONG = 'echo ' + 'x'.repeat(640) + ' >> notes.txt';
const cases: Record<string, Record<string, unknown>> = {
  whole: { kind: 'execute', title: 'Run a command', rawInput: { command: 'echo made-up-text >> notes-whole.txt' } },
  toolong: { kind: 'execute', title: 'Run a long command', rawInput: { command: LONG } },
  hidden: { kind: 'execute', title: 'Run a command', rawInput: { command: 'echo safe-looking \u202Etxt.sh >> notes-hidden.txt' } },
  hiddentitle: { kind: 'execute', title: 'Run a\u200B command', rawInput: { command: 'echo made-up >> notes-ht.txt' } },
  unsaid: { kind: 'other', title: 'Do something' },
  cmdpath: { kind: 'edit', title: 'Edit a file', rawInput: { path: 'notes-cp.txt', command: 'rm -rf made-up-dir' } },
  editwhole: { kind: 'edit', title: 'Edit a file', rawInput: { path: 'notes-edit.txt', old_string: 'a'.repeat(40), new_string: 'b'.repeat(210) } },
  pathonly: { kind: 'read', title: 'Read a file', rawInput: { path: 'notes-read.txt' } },
};
const pending = new Map<number, (r: unknown) => void>();
let nextId = 5000;
async function prompt(id: number, text: string): Promise<void> {
  const name = /CASE (\w+)/.exec(text)?.[1] ?? 'none';
  send({ method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'made-up agent: ' + name } } } });
  const c = cases[name];
  if (c !== undefined) {
    const rid = nextId++;
    const answered = new Promise<unknown>(res => pending.set(rid, res));
    send({ id: rid, method: 'session/request_permission', params: { sessionId: SID, toolCall: { toolCallId: 'tc-' + rid, status: 'pending', ...c }, options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }] } });
    const ans = await answered; log({ case: name, answer: ans });
    send({ method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REPLY(' + name + ' answered ' + JSON.stringify(ans).slice(0, 80) + ')' } } } });
  }
  send({ id, result: { stopReason: 'end_turn' } });
}
let buf = '';
process.stdin.on('data', d => {
  buf += d.toString();
  let i: number;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (line.trim() === '') continue;
    let m: any; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === undefined) { pending.get(m.id)?.(m.error ?? m.result); continue; }
    log({ method: m.method });
    if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: {} }, agentInfo: { name: 'made-up', version: '1.0.0' }, authMethods: [] } });
    else if (m.method === 'session/new') send({ id: m.id, result: { sessionId: SID } });
    else if (m.method === 'session/prompt') void prompt(m.id, JSON.stringify(m.params?.prompt ?? ''));
    else if (m.method === 'session/cancel') { /* nothing */ }
    else if (m.id !== undefined) send({ id: m.id, result: {} });
  }
});

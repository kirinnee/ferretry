/**
 * A real agent PROCESS for the SIT: the core over real pipes and a real journal, with a scripted fake model and two fake tools.
 * `FY_AGENT_HOME` holds `script-<N>.json` (N = `SCRIPT`): `{ "responses": ModelEvent[][] }`, one array of events per model call.
 * Tools: `echo` (kind execute) answers at once; `slow` (kind read) appends a line to `<home>/slow.log` and then never returns, so a
 * test can kill the process while it is "running". Every model request is appended to `<home>/requests.jsonl`.
 */
import { appendFileSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { AcpAgent } from '../../agent/core/agent.ts';
import { RpcPeer } from '../../agent/core/rpc.ts';
import type { ModelEvent, ModeDriver, ProviderAdapter, ToolHost } from '../../contract/index.ts';

const home = process.env.FY_AGENT_HOME as string;
const script = JSON.parse(readFileSync(join(home, `script-${process.env.SCRIPT ?? '1'}.json`), 'utf8')) as {
  responses: ModelEvent[][];
};
let call = 0;
const provider: ProviderAdapter = {
  stream(request) {
    appendFileSync(join(home, 'requests.jsonl'), `${JSON.stringify(request)}\n`);
    const events = script.responses[call++] ?? [{ type: 'stop', reason: 'end', message: [] }];
    return (async function* () {
      for (const event of events) yield event;
    })();
  },
};
const host: ToolHost = {
  list: () => [
    { name: 'echo', description: 'echo', input: {}, kind: 'execute' },
    { name: 'slow', description: 'slow', input: {}, kind: 'read' },
  ],
  async call(name) {
    if (name === 'echo') return { ok: true, text: 'echoed' };
    appendFileSync(join(home, 'slow.log'), 'started\n');
    return await new Promise(() => undefined);
  },
};
const driver: ModeDriver = {
  system: async () => 'system',
  tools: tools => tools,
  prepareCall: async ({ messages }) => ({ messages }),
  afterTurn: async () => undefined,
  compactNow: async () => undefined,
};
async function* stdinLines(): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let held = '';
  for await (const chunk of Bun.stdin.stream()) {
    held += decoder.decode(chunk, { stream: true });
    for (let feed = held.indexOf('\n'); feed >= 0; feed = held.indexOf('\n')) {
      yield held.slice(0, feed);
      held = held.slice(feed + 1);
    }
  }
  if (held.trim() !== '') yield held;
}
const peer = new RpcPeer({
  lines: stdinLines(),
  write: line => void writeSync(1, `${line}\n`),
  log: text => void process.stderr.write(`${text}\n`),
});
const agent = new AcpAgent(
  {
    home,
    mode: 'strict',
    version: 'sit',
    shellEnv: {},
    secretVars: [],
    createDriver: () => driver,
    provider,
    defaultModel: 'test-model',
    modelInfo: () => ({ providerId: 'test', limit: { context: 1000 } }),
    facts: async () => ({ skills: [], readableRoots: [home] }),
    instructions: async () => [],
    openTools: async () => ({ host, dispose: async () => undefined }),
    limits: { maxSteps: 10 },
    now: () => new Date(),
    newId: () => 'sess-sit',
    log: line => process.stderr.write(`${line}\n`),
    flushMs: 5,
  },
  peer,
);
await peer.run(agent);
await agent.shutdown();

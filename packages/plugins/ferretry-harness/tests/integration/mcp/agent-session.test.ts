import { afterEach, describe, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { runAcpAgent } from '../../../agent/main.ts';

// The real `runAcpAgent` over in-memory pipes: a session must OPEN its tools, with no MCP server at all and with one.
const FIXTURE = join(import.meta.dir, '../../support/mcp/app-fixture-server.ts');
const homes: string[] = [];
afterEach(async () => {
  for (const dir of homes.splice(0)) await rm(dir, { recursive: true, force: true });
});

type Frame = Record<string, unknown>;

async function newSession(mode: 'strict' | 'free', mcpServers: unknown[]): Promise<Frame> {
  const home = await mkdtemp(join(tmpdir(), 'fyh-f-agent-'));
  homes.push(home);
  await writeFile(
    join(home, 'provider-plan.json'),
    JSON.stringify({ wire: 'anthropic-messages', keyVar: 'ANTHROPIC_API_KEY' }),
  );
  const frames: Frame[] = [];
  let close: () => void = () => undefined;
  const closed = new Promise<void>(resolve => {
    close = resolve;
  });
  const lines = (async function* () {
    yield JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
    yield JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: home, mcpServers } });
    await closed;
  })();
  const running = runAcpAgent(
    {
      lines,
      write: line => {
        const frame = JSON.parse(line) as Frame;
        frames.push(frame);
        if (frame.id === 2) close();
      },
      log: () => undefined,
    },
    {
      mode,
      home,
      readable: [],
      vars: { FY_AGENT_MODE: mode, FY_AGENT_HOME: home, ANTHROPIC_API_KEY: 'sk-test-0123456789' },
    },
  );
  should(await running).equal(0);
  return frames.find(frame => frame.id === 2) ?? {};
}

describe('runAcpAgent opens a session', () => {
  it('in strict mode with no MCP server at all', async () => {
    const answer = await newSession('strict', []);
    should(answer.error).be.undefined();
    should(answer.result).have.property('sessionId');
  });

  it('in strict and in free mode with one stdio MCP server', async () => {
    const server = {
      name: 'apps',
      command: process.execPath,
      args: [FIXTURE],
      env: [{ name: 'FIXTURE_NAME', value: 'apps' }],
    };
    for (const mode of ['strict', 'free'] as const) {
      const answer = await newSession(mode, [server]);
      should(answer.error).be.undefined();
      should(answer.result).have.property('sessionId');
    }
  });
});

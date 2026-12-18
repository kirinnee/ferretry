/** The stdio wrapper of the fake ACP agent: `bun acp-agent-bin.ts [reply words]`. Test-only; speaks only when spoken to. */
import { FakeAcpAgent } from './acp-agent.ts';

const agent = new FakeAcpAgent({ reply: process.argv.slice(2).join(' ') || 'the build is green' });
let buffered = '';
for await (const chunk of Bun.stdin.stream()) {
  buffered += new TextDecoder().decode(chunk);
  for (let end = buffered.indexOf('\n'); end >= 0; end = buffered.indexOf('\n')) {
    const line = buffered.slice(0, end);
    buffered = buffered.slice(end + 1);
    for (const out of agent.receive(line)) process.stdout.write(`${out}\n`);
  }
}

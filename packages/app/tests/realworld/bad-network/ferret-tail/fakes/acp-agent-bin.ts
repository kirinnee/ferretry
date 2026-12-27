/** The stdio wrapper of the fake ACP agent: `bun acp-agent-bin.ts [reply words]`. Test-only; speaks only when spoken to. */
import { FakeAcpAgent } from './acp-agent.ts';

const agent = new FakeAcpAgent({
  reply: process.argv.slice(2).join(' ') || 'the build is green',
  configurable:
    process.env.FAKE_ACP_CONFIGURABLE === 'take' || process.env.FAKE_ACP_CONFIGURABLE === 'listed'
      ? process.env.FAKE_ACP_CONFIGURABLE
      : undefined,
});
let buffered = '';
for await (const chunk of Bun.stdin.stream()) {
  buffered += new TextDecoder().decode(chunk);
  for (let end = buffered.indexOf('\n'); end >= 0; end = buffered.indexOf('\n')) {
    const line = buffered.slice(0, end);
    buffered = buffered.slice(end + 1);
    // A slow agent: a prompt is answered after this many milliseconds, so a press can meet a turn that is running.
    const slow = Number(process.env.FAKE_ACP_SLOW_MS ?? '0');
    if (slow > 0 && line.includes('"session/prompt"')) await new Promise(done => setTimeout(done, slow));
    for (const out of agent.receive(line)) process.stdout.write(`${out}\n`);
  }
}

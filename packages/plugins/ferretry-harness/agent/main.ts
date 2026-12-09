import type { AgentEnv, AgentIo } from '../contract/index.ts';

/** `fy acp` runs this: the ACP agent over stdio. Resolves to the process exit code. Built by the agent-core PR (A). */
export async function runAcpAgent(_io: AgentIo, _env: AgentEnv): Promise<number> {
  throw new Error('not built yet');
}

import { describe, it } from 'bun:test';
import should from 'should';
import {
  type CgroupCommandPort,
  type CgroupHostFacts,
  CgroupLaunchPlanner,
  EnforcementRuntime,
} from '../../../../daemon/lib/cgroups/index.ts';
import {
  agentScopeInCommand,
  isHarnessScope,
  isTerminalScope,
  launchNonce,
} from '../../../../daemon/lib/cgroups/scope.ts';
import { GIBIBYTE } from '../../../../daemon/lib/protocol/limits.ts';

const HOST: CgroupHostFacts = {
  platform: 'linux',
  unifiedHierarchy: true,
  cpus: 8,
  physicalBytes: 32 * GIBIBYTE,
  memoryCeilingBytes: 24 * GIBIBYTE,
  ceilingSource: 'memory.high of user-1000.slice',
  swapBytes: 0,
};

/** The scope names the launch builder itself makes, with the daemon's own nonce generator: nothing is typed. */
async function scopesOf(terminal: boolean, times: number): Promise<readonly string[]> {
  const commands: CgroupCommandPort = { execute: async () => ({ code: 0, stdout: '', stderr: '' }) };
  const planner = new CgroupLaunchPlanner({
    warn: () => undefined,
    limits: async () => ({}),
    host: HOST,
    commands,
    sessions: { facts: async () => ({}) },
    enforcement: new EnforcementRuntime(
      async () => ({ kind: 'cgroups', ionice: true }),
      () => 1_000_000,
    ),
    nonce: launchNonce,
  });
  const names: string[] = [];
  for (let index = 0; index < times; index += 1) {
    const argv = await planner.command('ab12cd34-5678ef90', ['sh'], terminal ? { terminal: true } : {});
    const scope = agentScopeInCommand(argv);
    if (scope === undefined) throw new Error('the launch builder named no agent scope');
    names.push(scope);
  }
  return names;
}

describe('scope names: one function reads what the launch builder writes', () => {
  it('every terminal or job scope the builder makes (real nonces, digits-only ones included) is a terminal scope and not a harness', async () => {
    const names = await scopesOf(true, 400);
    for (const name of names) {
      should(isTerminalScope(name)).be.true();
      should(isHarnessScope(name)).be.false();
    }
  });

  it('every harness scope the builder makes is a harness scope and not a terminal', async () => {
    const names = await scopesOf(false, 400);
    for (const name of names) {
      should(isHarnessScope(name)).be.true();
      should(isTerminalScope(name)).be.false();
    }
  });

  it("the nonce is 8 hex characters; a harness nonce never starts with 't' (not hex), so the two cannot be mixed up", () => {
    for (let index = 0; index < 400; index += 1) should(launchNonce()).match(/^[0-9a-f]{8}$/u);
  });

  it('a name that is not an agent scope is neither', () => {
    should(isTerminalScope('session-3.scope')).be.false();
    should(isHarnessScope('session-3.scope')).be.false();
  });
});

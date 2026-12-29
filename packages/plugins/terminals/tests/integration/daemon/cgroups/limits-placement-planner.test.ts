import { describe, it } from 'bun:test';
import should from 'should';
import { hostCgroupFacts, LimitsPlacement } from '../../../../daemon/adapters/cgroups/index.ts';
import {
  CgroupLaunchPlanner,
  EnforcementRuntime,
  type EnforcementState,
} from '../../../../daemon/lib/cgroups/index.ts';
import type { LimitsConfig } from '../../../../daemon/lib/protocol/limits.ts';

/**
 * Placement over the REAL launch planner, on a host that cannot confine anything (no user manager answered the proof):
 * the live-manager test beside this one skips there, so this is the path a container or CI runner takes. The planner is
 * the real one and the host facts are this machine's own; only the manager's answer is fixed, at the outside edge.
 */
const direct: EnforcementState = {
  kind: 'direct',
  reason: 'the user’s systemd manager does not answer (exit 1)',
  ionice: false,
};

async function placement(limits: LimitsConfig) {
  const commands: (readonly string[])[] = [];
  const planner = new CgroupLaunchPlanner({
    limits: async () => limits,
    host: await hostCgroupFacts(),
    commands: {
      execute: async argv => {
        commands.push(argv);
        return { code: 1, stdout: '', stderr: 'no manager' };
      },
    },
    sessions: { facts: async () => ({}) },
    enforcement: new EnforcementRuntime(
      async () => direct,
      () => 0,
    ),
    nonce: () => 'n0nce',
  });
  return {
    subject: new LimitsPlacement(
      Object.assign(planner, { voiceRoom: async () => ({ bytes: 0, cores: 1, hard: false }) }),
      {} as never,
    ),
    commands,
  };
}

describe('placing a ferret child over the real launch planner on a host that cannot confine it', () => {
  it('should hand the command back untouched when the owner switched limits off', async () => {
    const { subject, commands } = await placement({ enabled: false });

    const placed = await subject.place('f-off' as never, ['env', '/bin/agent', 'acp']);

    should(placed).deepEqual({ ok: true, value: ['env', '/bin/agent', 'acp'] });
    should(commands).deepEqual([]);
  });

  it('should hand the command back untouched, and start it, when limits are on by default but nothing can be enforced', async () => {
    const { subject } = await placement({});

    const placed = await subject.place('f-default' as never, ['env', '/bin/agent', 'acp']);

    should(placed).deepEqual({ ok: true, value: ['env', '/bin/agent', 'acp'] });
  });

  it('should refuse with the reason, as a result, when the owner wrote enabled: true and the host cannot honour it', async () => {
    const { subject } = await placement({ enabled: true });

    const placed = await subject.place('f-must' as never, ['env', '/bin/agent', 'acp']);

    should(placed.ok).be.false();
    if (!placed.ok) should(placed.error).match(/cannot be applied: the user’s systemd manager does not answer/u);
  });

  it('should let voice start as any child, and say why, or refuse it as it refuses a ferret', async () => {
    const open = await (await placement({})).subject.voice();
    const refused = await (await placement({ enabled: true })).subject.voice();

    should(open.ok && open.value.kind).equal('open');
    should(refused.ok).be.false();
    if (!refused.ok) should(refused.error).match(/cannot be applied: the user’s systemd manager does not answer/u);
    should(await (await placement({})).subject.voiceRoom()).deepEqual({ bytes: 0, cores: 1, hard: false });
  });
});

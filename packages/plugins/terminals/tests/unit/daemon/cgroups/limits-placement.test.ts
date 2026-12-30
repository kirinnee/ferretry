import { describe, it } from 'bun:test';
import should from 'should';
import { LimitsPlacement } from '../../../../daemon/adapters/cgroups/index.ts';
import { CgroupError } from '../../../../daemon/lib/cgroups/index.ts';

const NO_VOICE = {
  voice: async () => ({ kind: 'open', because: 'not asked here' }) as const,
  voiceRoom: async () => ({ bytes: 0, cores: 1, hard: false }),
};
const NO_ENDS = {
  agentBegan: async () => undefined,
  endWithAgent: async () => undefined,
  noteStarted: async () => undefined,
};

/** Terminals' Placement port over the ferret limits: the planner's answer, or the one refusal it can give, as a result. */
describe("placing a ferret's child", () => {
  it("should hand back the planner's argv for that ferret, whatever it wrapped the command in", async () => {
    // Arrange
    const asked: [string, readonly string[]][] = [];
    const subject = new LimitsPlacement(
      {
        ...NO_VOICE,
        command: async (ferret, command) => {
          asked.push([ferret, command]);
          return ['systemd-run', '--user', '--scope', '--', ...command];
        },
      },
      NO_ENDS,
    );

    // Act
    const placed = await subject.place('f-1' as never, ['env', '/bin/agent', 'acp']);

    // Assert
    should(placed).deepEqual({
      ok: true,
      value: ['systemd-run', '--user', '--scope', '--', 'env', '/bin/agent', 'acp'],
    });
    should(asked).deepEqual([['f-1', ['env', '/bin/agent', 'acp']]]);
  });

  it('should answer a refusal, not throw, when limits were switched on by the owner and the host cannot apply them', async () => {
    // Arrange
    const subject = new LimitsPlacement(
      {
        ...NO_VOICE,
        command: async () => {
          throw new CgroupError(
            'unsupported',
            'limits are switched on in limits.yaml but cannot be applied: no user manager',
          );
        },
      },
      NO_ENDS,
    );

    // Act
    const placed = await subject.place('f-1' as never, ['env', '/bin/agent', 'acp']);

    // Assert
    should(placed.ok).be.false();
    if (!placed.ok) should(placed.error).match(/cannot be applied/u);
  });

  it('should hand the begin and the end of an agent without a window to the one stop of the terminals', async () => {
    // Arrange
    const said: unknown[] = [];
    const subject = new LimitsPlacement(
      { ...NO_VOICE, command: async (_ferret, command) => command },
      {
        agentBegan: async (ferret, pid, command) => void said.push([ferret, pid, command]),
        endWithAgent: async (ferret, endAgent) => {
          said.push(ferret);
          await endAgent();
        },
        noteStarted: async ferret => void said.push(`noted ${ferret}`),
      },
    );

    // Act
    await subject.began('f-1' as never, { pid: 7, command: ['agent'] });
    await subject.noteStarted('f-1' as never);
    await subject.end('f-1' as never, async () => void said.push('agent ended'));

    // Assert
    should(said).deepEqual([['f-1', 7, ['agent']], 'noted f-1', 'f-1', 'agent ended']);
  });
});

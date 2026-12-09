import { describe, it } from 'bun:test';
import should from 'should';
import { LimitsPlacement } from '../../../../daemon/adapters/cgroups/index.ts';
import { CgroupError } from '../../../../daemon/lib/cgroups/index.ts';

/** Terminals' Placement port over the ferret limits: the planner's answer, or the one refusal it can give, as a result. */
describe("placing a ferret's child", () => {
  it("should hand back the planner's argv for that ferret, whatever it wrapped the command in", async () => {
    // Arrange
    const asked: [string, readonly string[]][] = [];
    const subject = new LimitsPlacement({
      command: async (ferret, command) => {
        asked.push([ferret, command]);
        return ['systemd-run', '--user', '--scope', '--', ...command];
      },
    });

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
    const subject = new LimitsPlacement({
      command: async () => {
        throw new CgroupError(
          'unsupported',
          'limits are switched on in limits.yaml but cannot be applied: no user manager',
        );
      },
    });

    // Act
    const placed = await subject.place('f-1' as never, ['env', '/bin/agent', 'acp']);

    // Assert
    should(placed.ok).be.false();
    if (!placed.ok) should(placed.error).match(/cannot be applied/u);
  });
});

import { describe, it } from 'bun:test';
import should from 'should';
import { type PaneProcess, paneWorkSummary } from '../../../../../daemon/lib/session/processes/pane-processes.ts';

const harness: PaneProcess = { pid: 1, argv: 'claude', known: { kind: 'harness' }, cpuSeconds: 100 };
const shell = (pid: number, cpuSeconds?: number): PaneProcess => ({
  pid,
  ppid: 1,
  argv: '/usr/bin/zsh -c sleep 60',
  startedSecondsAgo: 30,
  ...(cpuSeconds === undefined ? {} : { cpuSeconds }),
});

describe('paneWorkSummary: the processor time of the youngest command', () => {
  it('should add up the whole tree of the youngest command, in milliseconds, when every row reported its time', () => {
    // Arrange: the shell and the program under it, 1.2504 s and 2 s of processor time
    const tree = [harness, shell(2, 1.2504), { pid: 3, ppid: 2, argv: 'sleep 60', cpuSeconds: 2 }];

    // Act
    const summary = paneWorkSummary(tree);

    // Assert
    should(summary).eql({
      toolCommand: true,
      commandKey: 'pid:2',
      leftoverBrowser: false,
      treeCpuMs: 3250,
      commandName: 'sleep',
    });
  });

  it('should give no processor time when one row of the tree did not report it', () => {
    // Arrange
    const tree = [harness, shell(2, 1), { pid: 3, ppid: 2, argv: 'sleep 60' }];

    // Act
    const summary = paneWorkSummary(tree);

    // Assert
    should(summary.toolCommand).equal(true);
    should(summary).not.have.property('treeCpuMs');
  });
});

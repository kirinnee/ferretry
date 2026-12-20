import { describe, it } from 'bun:test';
import should from 'should';
import { judgeCauses, killedByReboot, mayBeReboot, UNKNOWN_BOOT } from '../../daemon/lib/reboot.ts';

const line = (act: string, bootId: string) => ({ act, bootId });

describe('was it the restart that killed this ferret', () => {
  it('should say yes when its latest start was written under an earlier boot', () => {
    // Act / Assert
    should(killedByReboot([line('start', 'boot-1')], 'boot-2')).equal(true);
    should(killedByReboot([line('start', 'boot-0'), line('revive', 'boot-1')], 'boot-2')).equal(true);
  });

  it('should say no when its latest start is from this boot: it died of something else', () => {
    // Act / Assert
    should(killedByReboot([line('start', 'boot-2')], 'boot-2')).equal(false);
  });

  it('should say no for a ferret someone stopped, whatever the boot', () => {
    // Act / Assert
    should(killedByReboot([line('start', 'boot-1'), line('stop', 'boot-1')], 'boot-2')).equal(false);
    should(killedByReboot([line('start', 'boot-1'), line('stop', 'boot-2')], 'boot-2')).equal(false);
  });

  it('should say no for a ferret with no cause on disk', () => {
    // Act / Assert
    should(killedByReboot([], 'boot-2')).equal(false);
  });

  it('should prove nothing from a boot id that is unknown, now or when the line was written', () => {
    // Act / Assert
    should(killedByReboot([line('start', 'boot-1')], undefined)).equal(false);
    should(killedByReboot([line('start', 'boot-1')], '')).equal(false);
    should(killedByReboot([line('start', 'boot-1')], UNKNOWN_BOOT)).equal(false);
    should(killedByReboot([line('start', UNKNOWN_BOOT)], 'boot-2')).equal(false);
    should(killedByReboot([line('start', '')], 'boot-2')).equal(false);
  });

  it('should read only a vanished terminal or a signal as something a restart can do', () => {
    // Act / Assert
    should(['terminal_gone', 'tmux_crashed', 'signal'].every(mayBeReboot)).equal(true);
    should(mayBeReboot('agent_crashed')).equal(false);
  });

  it('should hold unknown acts, damaged lines, missing files and failed reads', () => {
    should(judgeCauses({ kind: 'read', causes: [line('invented', 'boot-1')] }, 'boot-2').kind).equal('held');
    for (const unreadable of [1, 2])
      should(judgeCauses({ kind: 'damaged', causes: [line('start', 'boot-1')], unreadable }, 'boot-2').kind).equal(
        'held',
      );
    should(judgeCauses({ kind: 'absent' }, 'boot-2').kind).equal('held');
    should(judgeCauses({ kind: 'unavailable' }, 'boot-2').kind).equal('held');
  });
});

import { describe, it } from 'bun:test';
import should from 'should';
import { judgeCauses, UNKNOWN_BOOT } from '../../daemon/lib/reboot.ts';

const line = (act: string, bootId: string) => ({ act, bootId });

const priorBoot = (causes: { act: string; bootId: string }[], boot: string | undefined): boolean =>
  judgeCauses({ kind: 'read', causes }, boot).kind === 'previous_boot';

describe('checked causes distinguish the launch boot; only the core hook proves reboot loss', () => {
  it('should say yes when its latest start was written under an earlier boot', () => {
    // Act / Assert
    should(priorBoot([line('start', 'boot-1')], 'boot-2')).equal(true);
    should(priorBoot([line('start', 'boot-0'), line('revive', 'boot-1')], 'boot-2')).equal(true);
  });

  it('should say no when its latest start is from this boot: it died of something else', () => {
    // Act / Assert
    should(priorBoot([line('start', 'boot-2')], 'boot-2')).equal(false);
  });

  it('should say no for a ferret someone stopped, whatever the boot', () => {
    // Act / Assert
    should(priorBoot([line('start', 'boot-1'), line('stop', 'boot-1')], 'boot-2')).equal(false);
    should(priorBoot([line('start', 'boot-1'), line('stop', 'boot-2')], 'boot-2')).equal(false);
  });

  it('should say no for a ferret with no cause on disk', () => {
    // Act / Assert
    should(priorBoot([], 'boot-2')).equal(false);
  });

  it('should prove nothing from a boot id that is unknown, now or when the line was written', () => {
    // Act / Assert
    should(priorBoot([line('start', 'boot-1')], undefined)).equal(false);
    should(priorBoot([line('start', 'boot-1')], '')).equal(false);
    should(priorBoot([line('start', 'boot-1')], UNKNOWN_BOOT)).equal(false);
    should(priorBoot([line('start', UNKNOWN_BOOT)], 'boot-2')).equal(false);
    should(priorBoot([line('start', '')], 'boot-2')).equal(false);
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

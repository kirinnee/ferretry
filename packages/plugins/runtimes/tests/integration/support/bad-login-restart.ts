import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';
import { BAD, CLEAN, type How, OTHER, rig } from './bad-login-rig.ts';

setDefaultTimeout(300_000);

/**
 * AFTER A RESTART WITH THE FILE STILL THAT WAY, the same changes are written: the version in effect survives a restart (the kernel
 * keeps what was accepted), so a login whose file waits or does not check stops nothing else on the next boot either.
 */
export function badLoginRestartRows(how: How): void {
  let daemon: FreshDaemon;
  const t = rig(() => daemon);

  describe(`login X is ${how} and the machine restarts`, () => {
    beforeAll(async () => {
      daemon = await startFreshDaemon({ signedInToClaude: true });
      await t.applied({ kind: 'setup.import', include: ['claude-code'] });
      await t.put('logins/x.yaml', CLEAN);
      await t.put('logins/y.yaml', OTHER);
      await t.seed('x-one', 'x');
      await t.seed('x-two', 'x');
      await t.seed('y-one', 'y');
      // A machine that has been running has published its runtimes once; the restart then republishes, as a real one does.
      await t.add('y-seed', 'y');
    });
    afterAll(async () => {
      await daemon?.stop();
    });

    it('the same changes are written: an add on Y and the removal of one of X’s two', async () => {
      await t.breakLogin('x', how);
      await daemon.restart();
      expect(
        await t.eventually(
          () => t.stateOf('x'),
          state => state === BAD[how].state,
        ),
      ).toBe(BAD[how].state);

      await t.add('y-two', 'y');
      await t.applied({ kind: 'runtime.remove', name: 'x-two' });

      expect(await t.names('y-')).toEqual(['y-one', 'y-seed', 'y-two']);
      expect(await t.names('x-')).toEqual(['x-one']);
    });
  });
}
